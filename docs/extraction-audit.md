# Audit d'extraction depuis Ki Voyage

Conformément à la mission (§6), le projet Pharma Fad est **totalement
indépendant** de Ki Voyage. Cet audit inventorie ce qui a été repris —
uniquement des éléments **génériques et non métier** — et ce qui a été
expressément exclu.

## Réutilisé (configuration et patterns génériques)

| Élément | Nature | Justification |
|---|---|---|
| `vitest.config.ts` + `test/apply-migrations.ts` | Configuration de tests (plugin `@cloudflare/vitest-plugin`, injection des migrations D1 en binding de test) | Outillage d'infrastructure, aucune logique métier |
| Versions de dépendances (`hono`, `wrangler`, `typescript`, `vitest`, `@cloudflare/*`) | Choix d'écosystème éprouvés sur le même runtime | Stabilité connue, compatibilité wrangler/Workers |
| Shape de `wrangler.jsonc` (assets + `run_worker_first` sur `/api/*`, binding D1) | Configuration de déploiement | Pattern standard du runtime, sans aucune route métier de transport |
| Principes d'authentification (PBKDF2 + sessions hachées + rôles en base) | **Réécrit intégralement** pour Pharma Fad | Concept de sécurité standard du web ; le code est nouveau, adapté aux rôles pharmaceutiques |
| Discipline d'ingénierie (tests à chaque étape, E2E navigateur, CI GitHub Actions, mobile-first) | Méthode de travail | Transférable à tout projet |

Aucun fichier de Ki Voyage n'a été copié : chaque module de Pharma Fad a été
écrit spécifiquement (vérifiable par lecture comparée des sources).

## Expressément exclu

- Toute table ou logique de transport : départs, routes de bus, billets,
  embarquements, QR de billetterie, manifestes, colis/express, compagnies.
- Toute page, style ou icône de Ki Voyage (ki.css, sprites, pages voyageur,
  business, contrôle, site institutionnel, CMS).
- Toute base de données, migration ou donnée de Ki Voyage.
- Aucune donnée fictive héritée : la base Pharma Fad ne contient que la
  configuration (`settings`) et les données créées par les opérations réelles.

## Vérifications d'indépendance

- `pharma-fad/` possède son propre dépôt Git (`git init` local, historique
  dédié), son propre `package.json`, son propre `wrangler.jsonc` (nom de
  worker `pharma-fad`, base D1 `pharma-fad`).
- `grep` des termes métier transport dans les sources Pharma Fad : aucun
  résultat (`departure`, `ticket`, `boarding`, `bus`, `plate`, `ki-voyage`).
- Identité visuelle distincte : design system `pf.css` écrit de zéro (vert
  santé Green Fad, aucun token commun avec ki.css).
