# Architecture — Pharma Fad

## Vue d'ensemble

Pharma Fad est une application monolithe modulaire déployée sur **Cloudflare
Workers** (runtime JavaScript à la périphérie) avec une base **D1** (SQLite
distribué) et des assets statiques servis directement par le réseau.

```
Navigateur / PWA                Cloudflare Worker                D1 (SQLite)
┌──────────────┐    HTTPS    ┌────────────────────────┐      ┌────────────┐
│ /app/  client │───────────▶│  Hono                   │─────▶│ users,     │
│ /pharmacy/    │            │  ├─ /api/auth           │      │ pharmacies,│
│ /courier/     │            │  ├─ /api/app (client)   │      │ stocks,    │
│ /admin/       │            │  ├─ /api/pharmacy       │      │ ordonnances│
│ assets statiques           │  ├─ /api/courier        │      │ commandes, │
│ (pf.css, shell.js)         │  ├─ /api/admin          │      │ livraisons,│
└──────────────┘            │  ├─ /api/catalog        │      │ paiements, │
                             │  └─ lib: crypto, auth, │      │ audit,     │
                             │     ai, audit          │      │ settings   │
                             └──────────┬─────────────┘      └────────────┘
                                        │ (optionnel)
                                 API LLM vision (ZAI_API_KEY)
```

## Découpage du code

```
src/
  index.ts            point d'entrée : session sur /api/*, routes, assets
  types.ts            bindings Env, types PfEnv/PfCtx/Role
  lib/
    crypto.ts         PBKDF2, SHA-256, AES-256-GCM, tokens aléatoires
    auth.ts           sessions (hashées en base), requireRole, cookies
    audit.ts          journal d'audit, événements métier, notifications
    ai.ts             analyse d'ordonnance (adaptateur LLM), scoring catalogue,
                      construction des paniers, garde-fous
  routes/
    auth.ts           register, login, logout, me, demandes de rôle
    app.ts            ordonnances chiffrées, correspondances, commandes client
    pharmacy.ts       stock/prix, produits, file des commandes, transitions,
                      image d'ordonnance (déchiffrée à la demande), livreurs, stats
    courier.ts        profil, zones, disponibilité, missions avec preuve
    admin.ts          pharmacies, agréments, staff, logistique, stats, settings, audit
migrations/
  0001_init.sql       modèle de données complet
  0002_seed_settings.sql   configuration (commissions, plans, juridiction)
test/                 vitest + pool workers (D1 réelle en mémoire)
public/               les 4 espaces + assets (design system pf.css, shell.js)
```

## Modèle de données (essentiel)

- **users / user_roles / sessions** — comptes, rôles (`customer`, `pharmacist`,
  `courier`, `platform_admin`), sessions hachées.
- **pharmacies / pharmacy_users** — établissements (agrément, statut
  `pending|verified|suspended`, plan d'abonnement, `commission_rate`),
  rattachement des professionnels.
- **products / pharmacy_stock** — catalogue national (présentation, DCI,
  dosage, forme, catégorie otc/prescription) et stock **par pharmacie**
  (quantité, prix FCFA, seuil d'alerte).
- **prescriptions / prescription_items** — ordonnance (image **chiffrée**),
  lignes lues (texte brut, normalisé, dosage, quantité, `confidence`,
  `needs_clarification`, `clarified_text`).
- **orders / order_items** — commande (statuts `pending → accepted → preparing
  → ready → in_delivery → delivered`, plus `rejected`, `clarification`,
  `cancelled`), totaux, commission, mode retrait/livraison.
- **couriers / courier_companies / courier_zones** — livreurs indépendants,
  employés de pharmacie, entreprises partenaires ; zones (quartier) et frais.
- **deliveries** — mission (statuts `assigned → accepted → picked_up →
  in_transit → delivered` ou `failed`), `pickup_code` (preuve de récupération),
  `proof_type/proof_note` (preuve de livraison).
- **payments** — mobile money / espèces, statuts `pending|paid|failed|refunded`.
- **events** — traçabilité métier (timeline de chaque commande et livraison).
- **audit_logs** — journal des opérations sensibles (accès, validations, config).
- **settings** — commissions, plans d'abonnement, logistique, paiements,
  référentiel juridique (JSON, modifiable par l'administration).

## Statuts et transitions

Commande :
```
pending ──accept──▶ accepted ──prepare──▶ preparing ──ready──▶ ready
   │  ├──reject──▶ rejected (paiement remboursé si payé)
   │  └──clarify──▶ clarification ──accept/prepare──▶ …
   └──cancel (client)──▶ cancelled
ready + retrait ──handover──▶ delivered
ready + livraison ──assign──▶ in_delivery ──(livreur deliver)──▶ delivered
```

Le stock est **sécurisé dès l'acceptation** (décrément) : les correspondances IA
ne proposent plus ces quantités à un autre client.

Livraison :
```
assigned ──accept──▶ accepted ──pickup──▶ picked_up ──in-transit──▶ in_transit
──deliver (code destinataire obligatoire)──▶ delivered
──fail (motif obligatoire)──▶ failed → livreur de nouveau disponible
```

## Frontend

Quatre applications HTML statiques (une par espace) partageant :
- `pf.css` — design system vert Green Fad, mobile-first, responsive
  (grilles fluides, tableaux à défilement horizontal, nav basse fixe) ;
- `shell.js` — client `api()` (cookies de session), toasts, modales de
  confirmation, formatage FCFA/dates, badges de statut, sprite d'icônes SVG,
  `requireAuth` (écran de connexion local par espace, garde par rôle).

Aucune dépendance frontend : pas de framework, pas de build. Les écrans
invoquent l'API et rendent le HTML côté client.

## Indépendance vis-à-vis de Ki Voyage

Projet distinct : dépôt Git propre, historique propre, migrations propres,
identité visuelle propre. Voir [`extraction-audit.md`](extraction-audit.md)
pour l'inventaire exact des patterns génériques réutilisés (configuration de
tests, structure d'assets) — aucun module métier de transport n'a été importé.
