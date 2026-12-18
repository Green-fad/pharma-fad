# Déploiement — Pharma Fad

## Prérequis

- Compte Cloudflare de Green Fad (Workers + D1).
- Node 22+, `npm install` effectué.

## Création de la base et des secrets

```bash
# Base D1 de production (récupérer l'id affiché)
npx wrangler d1 create pharma-fad
# → reporter database_id dans wrangler.jsonc

npx wrangler d1 migrations apply pharma-fad --remote

# Secrets (jamais dans le dépôt)
npx wrangler secret put PRESCRIPTION_KEY   # clé de chiffrement des ordonnances
npx wrangler secret put SESSION_SECRET     # (réservé aux évolutions de signature)
npx wrangler secret put ZAI_API_KEY        # clé du lecteur d'ordonnances (vision)
npx wrangler secret put ZAI_API_BASE       # endpoint compatible OpenAI
npx wrangler secret put ZAI_MODEL          # modèle vision choisi
```

En développement local uniquement : `.dev.vars` (non versionné) peut définir
`AI_MOCK=1` pour activer le moteur démo (OCR fourni par l'appelant) — **ne
jamais activer en production**.

## Déploiement

```bash
npx wrangler deploy
```

## Amorçage de la plateforme (opérations réelles, pas de seed)

1. Créer un compte administrateur : inscription publique sur `/app/`
   (ou `/api/auth/register`), puis attribuer le rôle via D1 :
   ```sql
   INSERT INTO user_roles (id, user_id, role)
   VALUES (lower(hex(randomblob(16))), (SELECT id FROM users WHERE email = 'admin@greenfad.ml'), 'platform_admin');
   ```
2. Se connecter à `/admin/`, créer la pharmacie (nom, **numéro d'agrément**),
   puis `Vérifier et activer` après contrôle du justificatif original.
3. Rattacher le pharmacien : le professionnel crée d'abord son compte
   (`/api/auth/register`), puis `Ajouter un agent` dans l'administration.
4. Le pharmacien déclare le catalogue (produits réels, DCI, dosages,
   catégories) et les stocks/prix réels de son établissement.
5. Rattacher les livreurs (rôle `courier` + profil : type indépendant /
   entreprise / employé de pharmacie, zones et tarifs par quartier).
6. Vérifier les commissions par pharmacie et la configuration
   (`/admin/` → Réglages).

## CI/CD

`.github/workflows/ci.yml` : `npm run typecheck` (TypeScript strict) puis
`npm test` (18 tests avec D1 réelle en mémoire) à chaque push et PR.

## Supervision

- `wrangler tail` pour les logs temps réel.
- Table `audit_logs` : journal des opérations sensibles, consultable dans
  `/admin/`.
- Santé : `GET /api/health`.
