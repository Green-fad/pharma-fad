# Pilote Bamako — dispositif et critères d'évaluation

## Périmètre du pilote

- **Ville : Bamako** (extension géographique après validation du pilote).
- Pharmacies partenaires vérifiées (agrément contrôlé avant activation).
- Livreurs indépendants et/ou une entreprise partenaire, couvrant les
  quartiers d'essai (Badalabougou, Hamdallaye, Kalaban Coura, Faladié,
  Sogoniko… — zones déclarées avec tarifs réels).
- Paiements : Orange Money, Moov Money, espèces à la remise.

## Indicateurs mesurés (données réelles des tableaux de bord)

| Indicateur | Source | Seuil de réussite indicatif |
|---|---|---|
| Qualité de reconnaissance des ordonnances | `prescriptions.ai_confidence`, taux de lignes `needs_clarification` | ≥ 70 % de lignes à `high` avant correction |
| Pertinence des correspondances | lignes sans candidat, substitutions refusées par les pharmaciens | taux de refus < 15 % |
| Fiabilité des stocks | commandes refusées pour stock insuffisant après acceptation d'un panier | < 5 % des lignes |
| Temps de traitement | écart `orders.created_at` → `ready` | médiane < 30 min en heures ouvrées |
| Facilité d'utilisation | taux de commande finalisée après analyse ; tickets support | à fixer avec les pharmacies |
| Fiabilité des livraisons | `deliveries.failed` / total livraisons | < 10 % |
| Satisfaction | mini-questionnaire au client après livraison (à instrumenter) | ≥ 4/5 |

## Dispositif opérationnel

1. **Avant lancement du pilote** : validation juridique (voir README §10) ;
   contrats pharmacies et livreurs signés ; support client désigné.
2. **Formation** : 30 minutes par pharmacie (file des commandes, vérification
   d'ordonnance, préparation, assignation livreur) ; le livreur installe la PWA.
3. **Fonctionnement** : les ordonnances sont chiffrées ; le pharmacien valide
   chaque commande ; la preuve de livraison (code destinataire) est obligatoire.
4. **Suivi** : revue hebdomadaire des indicateurs réels (`/admin/` → Vue),
   incidents et réclamations consignés, journal d'audit en archive.

## Gardes-fous pendant le pilote

- Aucune donnée fictive dans les tableaux de bord : les chiffres viennent des
  opérations réelles uniquement.
- L'IA n'invente ni prix ni disponibilité : toute anomalie de correspondance
  est visible côté pharmacie (ordonnance originale affichable à tout moment).
- Suspension d'une pharmacie possible en un clic en cas de problème.
- Lancement commercial : **bloqué** tant que la validation juridique et les
  conditions de paiement/remboursement/livraison ne sont pas confirmées.
