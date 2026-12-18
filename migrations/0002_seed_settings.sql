-- Configuration initiale de la plateforme (commissions, plans, modèles).
-- Ceci est de la CONFIGURATION, pas des données de démonstration :
-- les tableaux de bord n'affichent que des données d'exploitation réelles.
INSERT INTO settings (key, value) VALUES
  ('commissions', '{"orderDefaultRate": 10, "deliveryDefaultRate": 15}'),
  ('subscriptionPlans', '{"basic": {"label": "Basique", "monthlyFcfa": 15000}, "pro": {"label": "Pro", "monthlyFcfa": 35000}, "network": {"label": "Réseau", "monthlyFcfa": 90000}}'),
  ('logistics', '{"defaultFeeFcfa": 1000, "courierEarningsShare": 70}'),
  ('payments', '{"enabled": ["orange_money", "moov", "cash"], "autoConfirm": false}'),
  ('jurisdiction', '{"country": "Mali", "currency": "FCFA", "note": "Lancement commercial soumis à validation du cadre juridique (Ordonnance n° 2010-002 / CPP Mali)"}');
