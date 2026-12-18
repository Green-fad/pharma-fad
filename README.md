# Pharma Fad

**Plateforme pharmaceutique intelligente — Green Fad, Mali.**
Pharma Fad est un nom de travail, à confirmer avant tout lancement commercial.

Pharma Fad simplifie l'accès des patients aux médicaments : le client scanne son
ordonnance (ou recherche ses produits manuellement), l'intelligence artificielle
prépare un panier à partir des **stocks et prix réels** des pharmacies partenaires,
le pharmacien vérifie professionnellement la commande, la logistique livre avec
preuve de réception, et Green Fad supervise l'ensemble.

## Les quatre espaces

| Espace | URL | Rôle |
|---|---|---|
| Client (mobile & PWA) | `/app/` | scan d'ordonnance, panier proposé, recherche manuelle, commande, suivi |
| Pharmacie | `/pharmacy/` | catalogue, stocks, prix, commandes, ordonnances, validation, livreurs, stats |
| Logistique | `/courier/` | profil, zones, disponibilité, missions, preuve de livraison |
| Administration Green Fad | `/admin/` | pharmacies, justificatifs, logistique, commandes, commissions, audit |

Le portail public `/` présente la plateforme et route vers les espaces.

## Principes fondamentaux

1. **L'IA est optionnelle** : le parcours manuel (recherche + panier) est complet
   et autonome. Sans moteur de lecture configuré, la saisie assistée encadrée
   produit le même résultat.
2. **L'IA n'invente jamais rien** : elle ne fait que transcrire des lignes.
   Prix et disponibilités proviennent exclusivement des stocks réels des
   pharmacies vérifiées (`pharmacy_stock`). Les lignes incertaines sont marquées
   `confidence=low` et demandent confirmation du client ; le pharmacien vérifie
   l'ordonnance avant délivrance. Aucun diagnostic, aucune posologie, aucune
   substitution thérapeutique automatique.
3. **Le pharmacien reste responsable** : acceptation, préparation, remise et
   délivrance sont des actes professionnels validés dans l'espace pharmacie.
4. **La plateforme supervise, ne remplace pas** : l'administration Green Fad
   vérifie les agréments, règle les commissions et consulte l'audit — elle ne
   valide pas les actes de délivrance.
5. **Aucune donnée fictive** : les tableaux de bord affichent uniquement des
   données d'exploitation réelles.

## Sécurité (résumé)

- Mots de passe **PBKDF2-SHA256** (100 000 itérations, sel aléatoire).
- Sessions : token aléatoire 32 octets stocké **haché** (SHA-256), cookie
  `HttpOnly` `SameSite=Lax` (Secure en HTTPS), révocation serveur à la déconnexion.
- Ordonnances et justificatifs d'agrément **chiffrés AES-256-GCM** au repos
  (clé dérivée du secret `PRESCRIPTION_KEY`).
- Permissions par rôle (`customer`, `pharmacist`, `courier`, `platform_admin`),
  isolation **stricte** par pharmacie (`pharmacy_users`) : un pharmacien ne voit
  que les commandes et ordonnances de son établissement.
- **Les livreurs ne voient jamais les ordonnances ni les articles** : seuls
  l'itinéraire et les codes de remise leur sont exposés.
- Journal d'audit de toutes les opérations sensibles (accès ordonnance,
  validation pharmacie, vérification d'agrément, modification de configuration).

Détails : [`docs/securite.md`](docs/securite.md).

## Démarrage (développement local)

```bash
npm install
npx wrangler d1 migrations apply pharma-fad --local
npm run dev            # serveur sur http://127.0.0.1:8788
npm test               # 18 tests (unitaires + parcours complets + sécurité)
npm run typecheck      # TypeScript strict, zéro erreur
```

Premiers pas : créer un compte client sur `/app/`, puis un compte
administrateur (voir [`docs/deploiement.md`](docs/deploiement.md) pour le
rattachement des rôles), créer et vérifier une pharmacie, y rattacher un
pharmacien, déclarer le catalogue et les stocks.

## Tests

- `test/unit-ai.test.ts` — normalisation, scoring de correspondance, garde-fous
  anti-invention de `sanitizeAnalyzed`.
- `test/flow-full.test.ts` — parcours complet : inscription → ordonnance →
  analyse → panier (prix réels) → commande livraison → validation pharmacie →
  assignation livreur → pickup → livraison avec preuve → suivi client →
  indicateurs réels. Plus le cas d'annulation client.
- `test/security.test.ts` — 401/403, pas d'énumération de comptes, isolation
  entre pharmacies, confidentialité des ordonnances, stock insuffisant,
  révocation de session.
- `scripts/e2e-spaces.py` — E2E navigateur des quatre espaces (Playwright),
  mobile 375 px, zéro erreur JS.

## Le moteur IA

Adaptateur LLM compatible OpenAI (`ZAI_API_KEY`, `ZAI_API_BASE`, `ZAI_MODEL`,
via `wrangler secret put`). Sans clé configurée : mode assisté, jamais de
blocage du client. Le prompt système impose la transcription stricte des lignes
et interdit prix, posologie et diagnostic ; la sortie est validée et bornée par
`sanitizeAnalyzed` avant tout usage. Le matching catalogue (`scoreMatch`) est
déterministe et testé : égalité exacte (1), DCI (1), sous-chaîne (0.85),
tous les tokens (0.75), aucun rapport (0).

## Déploiement et pilote

Pilote prévu à **Bamako** avec des pharmacies partenaires et un dispositif
logistique réellement opérationnels. Voir
[`docs/pilote-bamako.md`](docs/pilote-bamako.md) (critères d'évaluation) et
[`docs/deploiement.md`](docs/deploiement.md) (procédure Cloudflare Workers +
D1, secrets, rattachement des professionnels).

**Aucun lancement commercial avant la validation du cadre juridique applicable
au Mali** (autorisations, catégories de produits délivrables par ce canal,
protection des données de santé, responsabilités respectives).

© 2026 Green Fad.
