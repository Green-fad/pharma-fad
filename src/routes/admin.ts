// ============================================================
// /api/admin — administration centrale Green Fad
// Supervise la plateforme SANS se substituer aux responsabilités
// professionnelles des pharmaciens (mission §2D).
// ============================================================
import { Hono } from "hono";
import type { PfEnv, DBRow } from "../types";
import { uuid } from "../lib/crypto";
import { requireRole } from "../lib/auth";
import { audit, notify } from "../lib/audit";


export const adminRoutes = new Hono<PfEnv>();
adminRoutes.use("*", requireRole("platform_admin"));

// ---- pharmacies : création, vérification des justificatifs -------------------
adminRoutes.post("/pharmacies", async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const name = String(b.name || "").trim();
  const license = String(b.licenseNumber || "").trim();
  if (name.length < 3 || !license) return c.json({ error: "Nom et numéro d'agrément requis" }, 400);
  const id = uuid();
  await c.env.DB.prepare(
    "INSERT INTO pharmacies (id, name, license_number, city, district, address, phone, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, name.slice(0, 140), license.slice(0, 80), String(b.city || "Bamako"), String(b.district || "") || null,
    String(b.address || "") || null, String(b.phone || "") || null, String(b.email || "") || null).run();
  await audit(c, "pharmacy.create", "pharmacy", id, { name });
  return c.json({ pharmacyId: id }, 201);
});

adminRoutes.get("/pharmacies", async (c) => {
  const rows = (
    await c.env.DB.prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM pharmacy_users pu WHERE pu.pharmacy_id = p.id) AS staff,
              (SELECT COUNT(*) FROM orders o WHERE o.pharmacy_id = p.id AND o.status = 'delivered') AS deliveredOrders
       FROM pharmacies p ORDER BY p.created_at DESC LIMIT 200`
    ).all<DBRow>()
  ).results;
  return c.json({ pharmacies: rows });
});

// rattachement professionnel : pharmacien → pharmacie
// (déclaré AVANT le gestionnaire générique /:id/:action : en Hono,
// la première route déclarée gagne quand deux patterns matchent)
adminRoutes.post("/pharmacies/:id/staff", async (c) => {
  const pid = c.req.param("id");
  const b = await c.req.json().catch(() => ({})) as any;
  const email = String(b.email || "").trim().toLowerCase();
  const u = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<DBRow>();
  if (!u) return c.json({ error: "Aucun compte avec cet e-mail (le professionnel doit d'abord créer son compte)" }, 404);
  await c.env.DB.prepare("INSERT OR IGNORE INTO pharmacy_users (id, pharmacy_id, user_id, role) VALUES (?, ?, ?, ?)")
    .bind(uuid(), pid, u.id, b.role === "pharmacy_admin" ? "pharmacy_admin" : "pharmacist").run();
  await c.env.DB.prepare("INSERT OR IGNORE INTO user_roles (id, user_id, role) VALUES (?, ?, 'pharmacist')").bind(uuid(), u.id).run();
  await notify(c, u.id, "Affectation pharmacie", "Vous avez été rattaché à une pharmacie sur Pharma Fad par l'administration.");
  await audit(c, "pharmacy.staff", "pharmacy", pid, { email });
  return c.json({ ok: true }, 201);
});

adminRoutes.post("/pharmacies/:id/:action", async (c) => {
  const action = c.req.param("action");
  const p = await c.env.DB.prepare("SELECT * FROM pharmacies WHERE id = ?").bind(c.req.param("id")).first<DBRow>();
  if (!p) return c.json({ error: "Pharmacie introuvable" }, 404);
  const b = await c.req.json().catch(() => ({})) as any;
  if (action === "verify") {
    await c.env.DB.prepare("UPDATE pharmacies SET status = 'verified', verified_at = datetime('now'), verified_by = ? WHERE id = ?")
      .bind((c.get("user") as any).id, p.id).run();
    const staff = (await c.env.DB.prepare("SELECT user_id FROM pharmacy_users WHERE pharmacy_id = ?").bind(p.id).all<DBRow>()).results;
    for (const s of staff) await notify(c, s.user_id, "Pharmacie vérifiée", "Votre établissement est activé sur Pharma Fad : catalogue, stocks et commandes sont ouverts.");
  } else if (action === "suspend") {
    await c.env.DB.prepare("UPDATE pharmacies SET status = 'suspended' WHERE id = ?").bind(p.id).run();
  } else if (action === "commission") {
    const rate = parseFloat(String(b.rate ?? ""));
    if (!Number.isFinite(rate) || rate < 0 || rate > 30) return c.json({ error: "Taux de commission invalide (0–30 %)" }, 400);
    await c.env.DB.prepare("UPDATE pharmacies SET commission_rate = ? WHERE id = ?").bind(rate, p.id).run();
  } else if (action === "plan") {
    const plan = String(b.plan || "");
    if (!["basic", "pro", "network"].includes(plan)) return c.json({ error: "Plan inconnu" }, 400);
    await c.env.DB.prepare("UPDATE pharmacies SET subscription_plan = ? WHERE id = ?").bind(plan, p.id).run();
  } else return c.json({ error: "Action inconnue" }, 400);
  await audit(c, "pharmacy." + action, "pharmacy", p.id as string, b);
  return c.json({ ok: true });
});

// rattachement professionnel : la route /staff est déclarée plus haut
// (première déclarée = gagnante en Hono)

// création d'une entreprise partenaire
adminRoutes.post("/logistics/companies", async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const name = String(b.name || "").trim();
  if (!name) return c.json({ error: "Nom requis" }, 400);
  const id = uuid();
  await c.env.DB.prepare("INSERT INTO courier_companies (id, name, contact_phone, city) VALUES (?, ?, ?, ?)")
    .bind(id, name.slice(0, 120), String(b.contactPhone || ""), String(b.city || "Bamako")).run();
  await audit(c, "logistics.company.create", "courier_company", id);
  return c.json({ ok: true, companyId: id }, 201);
});

// livreurs / entreprises logistiques
adminRoutes.get("/logistics", async (c) => {
  const companies = (await c.env.DB.prepare("SELECT * FROM courier_companies ORDER BY created_at DESC").all<DBRow>()).results;
  const couriers = (
    await c.env.DB.prepare(
      `SELECT cr.id, cr.type, cr.vehicle, cr.city, cr.status, u.full_name, cc.name AS companyName,
              (SELECT COUNT(*) FROM deliveries d WHERE d.courier_id = cr.id AND d.status = 'delivered') AS delivered
       FROM couriers cr JOIN users u ON u.id = cr.user_id LEFT JOIN courier_companies cc ON cc.id = cr.company_id
       ORDER BY cr.created_at DESC LIMIT 200`
    ).all<DBRow>()
  ).results;
  return c.json({ companies, couriers });
});

adminRoutes.post("/logistics/companies/:id/:action", async (c) => {
  const action = c.req.param("action");
  const id = c.req.param("id");
  if (action === "verify") await c.env.DB.prepare("UPDATE courier_companies SET status = 'verified' WHERE id = ?").bind(id).run();
  else if (action === "suspend") await c.env.DB.prepare("UPDATE courier_companies SET status = 'suspended' WHERE id = ?").bind(id).run();
  else return c.json({ error: "Action inconnue" }, 400);
  await audit(c, "logistics.company." + action, "courier_company", id);
  return c.json({ ok: true });
});

// rattachement livreur (rôle + profil)
adminRoutes.post("/logistics/couriers", async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const email = String(b.email || "").trim().toLowerCase();
  const u = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<DBRow>();
  if (!u) return c.json({ error: "Aucun compte avec cet e-mail" }, 404);
  await c.env.DB.prepare("INSERT OR IGNORE INTO user_roles (id, user_id, role) VALUES (?, ?, 'courier')").bind(uuid(), u.id).run();
  await c.env.DB.prepare("INSERT OR IGNORE INTO couriers (id, user_id, type, company_id, vehicle, city) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(uuid(), u.id, b.type === "company" ? "company" : "independent",
      b.companyId || null, ["moto", "tricycle", "voiture", "velo"].includes(b.vehicle) ? b.vehicle : "moto", String(b.city || "Bamako")).run();
  await notify(c, u.id, "Compte livreur activé", "Votre profil livreur Pharma Fad est prêt : définissez vos zones et votre disponibilité.");
  await audit(c, "logistics.courier.attach", "user", u.id, { email });
  return c.json({ ok: true }, 201);
});

// ---- supervision commandes + indicateurs réels -------------------------------
adminRoutes.get("/orders", async (c) => {
  const rows = (
    await c.env.DB.prepare(
      `SELECT o.id, o.code, o.status, o.total_fcfa, o.commission_amount, o.payment_status, o.created_at,
              ph.name AS pharmacyName, u.full_name AS clientName
       FROM orders o JOIN pharmacies ph ON ph.id = o.pharmacy_id JOIN users u ON u.id = o.client_id
       ORDER BY o.created_at DESC LIMIT 200`
    ).all<DBRow>()
  ).results;
  return c.json({ orders: rows });
});

adminRoutes.get("/stats", async (c) => {
  const s = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM pharmacies WHERE status = 'verified') AS verifiedPharmacies,
       (SELECT COUNT(*) FROM pharmacies WHERE status = 'pending') AS pendingPharmacies,
       (SELECT COUNT(*) FROM orders) AS totalOrders,
       (SELECT COUNT(*) FROM orders WHERE status = 'delivered') AS deliveredOrders,
       (SELECT COALESCE(SUM(commission_amount), 0) FROM orders WHERE status IN ('delivered','in_delivery')) AS commissionsFcfa,
       (SELECT COALESCE(SUM(delivery_fee), 0) FROM orders WHERE status = 'delivered') as logisticsFcfa,
       (SELECT COUNT(*) FROM couriers WHERE status != 'offline') AS activeCouriers,
       (SELECT COUNT(*) FROM prescriptions) AS prescriptions,
       (SELECT COUNT(*) FROM deliveries WHERE status = 'failed') AS failedDeliveries
     `
  ).first<DBRow>();
  return c.json(s);
});

// ---- configuration commerciale (commissions, plans, paiements) ---------------
adminRoutes.get("/settings", async (c) => {
  const rows = (await c.env.DB.prepare("SELECT key, value FROM settings").all<DBRow>()).results;
  return c.json({ settings: Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)])) });
});

adminRoutes.put("/settings/:key", async (c) => {
  const key = c.req.param("key");
  if (!["commissions", "subscriptionPlans", "logistics", "payments"].includes(key))
    return c.json({ error: "Clé de configuration non modifiable ici" }, 400);
  const b = await c.req.json().catch(() => null);
  if (b === null) return c.json({ error: "JSON requis" }, 400);
  await c.env.DB.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  ).bind(key, JSON.stringify(b)).run();
  await audit(c, "settings.update", "settings", key, b);
  return c.json({ ok: true });
});

// ---- audit et incidents --------------------------------------------------------
adminRoutes.get("/audit", async (c) => {
  const rows = (
    await c.env.DB.prepare(
      `SELECT a.action, a.entity, a.entity_id, a.created_at, u.email AS actor
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
       ORDER BY a.created_at DESC LIMIT 200`
    ).all<DBRow>()
  ).results;
  return c.json({ audit: rows });
});
