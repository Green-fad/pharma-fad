-- ============================================================
-- Pharma Fad — modèle de données v1 (Green Fad, Mali)
-- Isolation stricte par pharmacie, traçabilité de toutes les
-- opérations sensibles, aucune donnée de démonstration ici :
-- le catalogue et les pharmacies sont créés par les opérations réelles.
-- ============================================================

-- Comptes et rôles -----------------------------------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL COLLATE NOCASE,
  full_name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,            -- pbkdf2-sha256$iterations$salt$hash
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,                     -- customer|pharmacist|courier|platform_admin
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, role)
);
CREATE INDEX idx_roles_user ON user_roles(user_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT UNIQUE NOT NULL,        -- empreinte SHA-256 du token (jamais le token)
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- Pharmacies ------------------------------------------------------------------
CREATE TABLE pharmacies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  license_number TEXT NOT NULL,           -- numéro d'agrément (ordre pharmaceutique)
  license_doc_encrypted TEXT,             -- justificatif chiffré AES-GCM (base64)
  license_doc_mime TEXT,
  city TEXT NOT NULL DEFAULT 'Bamako',
  district TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending|verified|suspended
  subscription_plan TEXT NOT NULL DEFAULT 'basic', -- basic|pro|network
  commission_rate REAL NOT NULL DEFAULT 10,        -- % commission plateforme (configurable)
  verified_at TEXT,
  verified_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE pharmacy_users (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'pharmacist', -- pharmacist|pharmacy_admin
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(pharmacy_id, user_id)
);
CREATE INDEX idx_pu_user ON pharmacy_users(user_id);

-- Catalogue national et stocks par pharmacie ---------------------------------
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,                     -- présentation commerciale (ex. Paracétamol 500 mg)
  dci TEXT,                               -- molécule
  dosage TEXT,
  form TEXT,                              -- comprimé|sirop|gélule|pommade|injection...
  category TEXT NOT NULL DEFAULT 'otc',   -- prescription|otc
  manufacturer TEXT,
  keywords TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_products_name ON products(name);

CREATE TABLE pharmacy_stock (
  id TEXT PRIMARY KEY,
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL DEFAULT 0,
  price_fcfa REAL NOT NULL,
  low_stock_threshold INTEGER NOT NULL DEFAULT 5,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(pharmacy_id, product_id)
);
CREATE INDEX idx_stock_product ON pharmacy_stock(product_id);

-- Ordonnances (images chiffrées au repos) ------------------------------------
CREATE TABLE prescriptions (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES users(id),
  encrypted_image TEXT NOT NULL,          -- AES-GCM, base64 (le clé dérive d'un secret)
  image_mime TEXT NOT NULL DEFAULT 'image/jpeg',
  status TEXT NOT NULL DEFAULT 'uploaded', -- uploaded|analyzing|analyzed|attached
  ai_engine TEXT,
  ai_confidence REAL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_presc_client ON prescriptions(client_id);

CREATE TABLE prescription_items (
  id TEXT PRIMARY KEY,
  prescription_id TEXT NOT NULL REFERENCES prescriptions(id),
  raw_text TEXT NOT NULL,                 -- texte lu (IA ou saisie du client)
  normalized_name TEXT,
  dosage TEXT,
  qty INTEGER NOT NULL DEFAULT 1,
  confidence TEXT NOT NULL DEFAULT 'low', -- high|medium|low
  needs_clarification INTEGER NOT NULL DEFAULT 0,
  clarified_text TEXT,                    -- confirmation/correction du client
  matched_product_id TEXT REFERENCES products(id),
  match_score REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pitems_presc ON prescription_items(prescription_id);

-- Commandes -------------------------------------------------------------------
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,              -- PF-XXXXXX
  client_id TEXT NOT NULL REFERENCES users(id),
  pharmacy_id TEXT NOT NULL REFERENCES pharmacies(id),
  prescription_id TEXT REFERENCES prescriptions(id),
  status TEXT NOT NULL DEFAULT 'pending',
  -- pending|accepted|rejected|clarification|preparing|ready|in_delivery|delivered|cancelled
  items_total_fcfa REAL NOT NULL DEFAULT 0,
  total_fcfa REAL NOT NULL DEFAULT 0,     -- articles + frais livraison
  delivery_mode TEXT NOT NULL DEFAULT 'pickup',   -- pickup|delivery
  delivery_district TEXT,
  delivery_address TEXT,
  delivery_fee REAL NOT NULL DEFAULT 0,
  commission_rate REAL NOT NULL DEFAULT 10,
  commission_amount REAL NOT NULL DEFAULT 0,
  payment_method TEXT,                    -- orange_money|moov|cash
  payment_status TEXT NOT NULL DEFAULT 'unpaid',  -- unpaid|paid|refunded
  payment_ref TEXT,
  note TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_orders_client ON orders(client_id);
CREATE INDEX idx_orders_pharmacy ON orders(pharmacy_id);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  name_snapshot TEXT NOT NULL,
  dosage TEXT,
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  subtotal REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok'       -- ok|replaced|unavailable
);
CREATE INDEX idx_oitems_order ON order_items(order_id);

CREATE TABLE events (                     -- traçabilité des opérations sensibles
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,                   -- order|delivery|prescription|pharmacy|payment
  entity_id TEXT NOT NULL,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_events_entity ON events(entity, entity_id);

-- Logistique -------------------------------------------------------------------
CREATE TABLE courier_companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_phone TEXT,
  city TEXT NOT NULL DEFAULT 'Bamako',
  status TEXT NOT NULL DEFAULT 'pending', -- pending|verified|suspended
  commission_rate REAL NOT NULL DEFAULT 15,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE couriers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  type TEXT NOT NULL DEFAULT 'independent', -- pharmacy_employee|independent|company
  company_id TEXT REFERENCES courier_companies(id),
  pharmacy_id TEXT REFERENCES pharmacies(id),  -- employé d'une pharmacie
  vehicle TEXT NOT NULL DEFAULT 'moto',
  city TEXT NOT NULL DEFAULT 'Bamako',
  status TEXT NOT NULL DEFAULT 'offline',     -- available|busy|offline
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE courier_zones (
  id TEXT PRIMARY KEY,
  courier_id TEXT REFERENCES couriers(id),
  company_id TEXT REFERENCES courier_companies(id),
  city TEXT NOT NULL DEFAULT 'Bamako',
  district TEXT NOT NULL,
  fee_fcfa REAL NOT NULL DEFAULT 1000,
  UNIQUE(courier_id, district)
);
CREATE INDEX idx_zones_company ON courier_zones(company_id);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  courier_id TEXT REFERENCES couriers(id),
  company_id TEXT REFERENCES courier_companies(id),
  district TEXT,
  fee_fcfa REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  -- pending|assigned|accepted|picked_up|in_transit|delivered|failed
  pickup_code TEXT NOT NULL,              -- remis par la pharmacie au livreur (preuve de récupération)
  proof_type TEXT,
  proof_note TEXT,
  picked_up_at TEXT,
  delivered_at TEXT,
  failed_at TEXT,
  fail_reason TEXT,
  assigned_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_deliv_courier ON deliveries(courier_id);
CREATE INDEX idx_deliv_order ON deliveries(order_id);

-- Paiements --------------------------------------------------------------------
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  amount REAL NOT NULL,
  method TEXT NOT NULL,                   -- orange_money|moov|cash
  status TEXT NOT NULL DEFAULT 'pending', -- pending|paid|failed|refunded
  ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_pay_order ON payments(order_id);

-- Notifications, audit, configuration -----------------------------------------
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_notif_user ON notifications(user_id);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  meta TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_actor ON audit_logs(actor_user_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                    -- JSON
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
