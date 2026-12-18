# Sécurité et protection des données — Pharma Fad

## Menaces couvertes et parades

| Menace | Parade implémentée |
|---|---|
| Vol de mots de passe | PBKDF2-SHA256, 100 000 itérations, sel 16 octets aléatoire par compte (`src/lib/crypto.ts`) |
| Énumération de comptes | Même message « E-mail ou mot de passe incorrect » pour compte inconnu et mot de passe faux (testé) |
| Vol de session | Token 32 octets CSPRNG, stocké **haché** (SHA-256) ; la base ne contient jamais le token |
| Fixation / réutilisation | Cookie `HttpOnly` (inaccessible en JS), `SameSite=Lax`, TTL 30 j, révocation serveur au logout (testé) |
| TLS | Cookie `Secure` dès que la requête est HTTPS (`x-forwarded-proto` honoré derrière les proxies) |
| Escalade de privilèges | `requireRole` sur chaque espace ; les rôles professionnels sont attribués uniquement par l'administration après vérification des justificatifs |
| Fuite inter-pharmacies | Toute requête pharmacie est bornée par `pharmacy_users` ; une commande d'une autre pharmacie répond **404** (testé) |
| Fuite vers les livreurs | L'API missions n'expose ni articles ni ordonnance (testé : le JSON ne contient ni le nom du médicament ni la moindre référence d'ordonnance) |
| Vol d'ordonnances | Image **chiffrée AES-256-GCM** au repos ; déchiffrement uniquement à la demande, réservé au client propriétaire et aux pharmaciens de l'établissement traitant ; chaque consultation est journalisée (`prescription.view`) |
| Stock negatif / survente | La commande vérifie le stock réel de la pharmacie ciblée avant insertion (testé : refus 409, stock intact) |
| Doubles assignations | Une seule livraison active par commande ; le livreur passe `busy` jusqu'à la clôture de mission |
| Falsification de preuve | Code de réception destinataire obligatoire (≥ 4 caractères) + code de récupération pharmacie |
| Non-répudiation | `audit_logs` (acteur, action, entité, IP) + `events` (timeline métier) |

## Chiffrement au repos

- Clé AES-256-GCM dérivée du secret `PRESCRIPTION_KEY` (PBKDF2 50 000 itérations,
  sel fixe `pharma-fad-prescriptions-v1`) : changer le secret invalide les
  documents chiffrés — procédure de rotation à planifier avec re-chiffrement.
- IV aléatoire 12 octets par chiffrement ; sortie base64 `iv:ciphertext`.
- Champs concernés : `prescriptions.encrypted_image`,
  `pharmacies.license_doc_encrypted`.

## Confidentialité du parcours

1. Le client voit ses ordonnances et ses commandes, rien d'autre (testé : 404
   sur les objets d'autrui).
2. Le pharmacien voit les commandes de son établissement et l'image des
   ordonnances qui y sont attachées, uniquement après login professionnel.
3. Le livreur voit : code de commande, pharmacie (récupération), quartier,
   adresse de livraison, frais. **Aucun contenu médical** (testé).
4. L'administration voit les indicateurs agrégés et le journal d'audit ; elle
   n'a pas d'écran de lecture des ordonnances.

## Données de santé (exigences Mali)

Avant le lancement commercial, valider avec le cadre légal malien :
- base de conservation et durée (ordonnances chiffrées, purge planifiée) ;
- consentement et information du patient (écran d'onboarding à compléter) ;
- hébergement et sous-traitants (Cloudflare) ;
- droit d'accès et de suppression (procédures à écrire) ;
- responsabilités Green Fad / pharmacien / livreur (contrats).

La table `settings.jurisdiction` mémorise la référence juridique validée
(`Ordonnance n° 2010-002` / CPP Mali — à confirmer par le conseil juridique).

## Sauvegardes et restauration

- D1 : export planifié recommandé (`wrangler d1 export`) — à mettre en place
  au moment du pilote (fréquence : quotidienne, rétention 30 jours, test de
  restauration mensuel documenté).
- Les secrets (`PRESCRIPTION_KEY`, `SESSION_SECRET`, clés LLM) sont gérés via
  `wrangler secret put` : leur perte est irréversible pour les données
  chiffrées — les sauvegarder dans le coffre de Green Fad.
