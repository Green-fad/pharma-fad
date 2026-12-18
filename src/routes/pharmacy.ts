// ============================================================
// /api/pharmacy — espace professionnel
// Isolation stricte : toute requête est bornée aux pharmacies
// d'affectation de l'utilisateur (pharmacy_users). Le pharmacien
// vérifie l'ordonnance et la commande avant délivrance.
// ============================================================
import { Hono } from "hono";
import type { PfEnv, DBRow } from "../types";
import { uuid, decryptText, randomToken } from "../lib/crypto";
import { requireRole } from "../lib/auth";
import { audit, event, notify } from "../lib/audit";


export const pharmacyRoutes = new Hono<PfEnv>();
pharmacyRoutes.use("*", requireRole("pharmacist"));

async function myPharmacies(c: any): Promise<string[]> {
  const user: any = c.get("user");
  return user.pharmacies || [];
}

async function requirePharmacy(c: any): Promise<string> {
  const ids = await myPharmacies(c);
  if (!ids.length) throw new Error("no-pharmacy");
  if (ids.length === 1) return ids[0];
  // pharmacien multi-pharmacies : la pharmacie de travail est choisie
  // explicitement (query ou champ pharmacyId du corps, toujours vérifié)
  const wanted = c.req.query("pharmacyId") || ((await c.req.json().catch(() => ({})) as any) as any).pharmacyId;
  if (wanted && ids.includes(wanted)) return wanted;
  return ids[0];
}

pharmacyRoutes.use("*", async (c, next) => {
  try { await requirePharmacy(c as any); await next(); }
  catch (e) { if (String(e) === "Error: no-pharmacy") return c.json({ error: "Aucune pharmacie d'affectation pour ce compte" }, 403); throw e; }
});

// ---- stock et catalogue ------------------------------------------------------
pharmacyRoutes.get("/stock", async (c) => {
  const pid = await requirePharmacy(c);
  const rows = (
    await c.env.DB.prepare(
      `SELECT s.product_id AS productId, p.name, p.dci, p.dosage, p.form, p.category,
              s.qty, s.price_fcfa AS priceFcfa, s.low_stock_threshold AS lowThreshold, s.updated_at
       FROM pharmacy_stock s JOIN products p ON p.id = s.product_id
       WHERE s.pharmacy_id = ? ORDER BY p.name LIMIT 500`
    ).bind(pid).all<DBRow>()
  ).results;
  return c.json({ pharmacyId: pid, stock: rows });
});

pharmacyRoutes.put("/stock/:productId", async (c) => {
  const pid = await requirePharmacy(c);
  const b = await c.req.json().catch(() => ({})) as any;
  const qty = parseInt(String(b.qty ?? ""), 10);
  const price = parseFloat(String(b.priceFcfa ?? ""));
  if (!Number.isFinite(qty) || qty < 0 || qty > 100000 || !Number.isFinite(price) || price <= 0)
    return c.json({ error: "Quantité et prix (FCFA) valides requis" }, 400);
  const prod = await c.env.DB.prepare("SELECT id FROM products WHERE id = ?").bind(c.req.param("productId")).first();
  if (!prod) return c.json({ error: "Produit inconnu au catalogue national" }, 404);
  const threshold = parseInt(String(b.lowThreshold ?? 5), 10) || 5;
  await c.env.DB.prepare(
    `INSERT INTO pharmacy_stock (id, pharmacy_id, product_id, qty, price_fcfa, low_stock_threshold, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(pharmacy_id, product_id) DO UPDATE SET qty = excluded.qty, price_fcfa = excluded.price_fcfa,
       low_stock_threshold = excluded.low_stock_threshold, updated_at = datetime('now')`
  ).bind(uuid(), pid, c.req.param("productId"), qty, price, threshold).run();
  await audit(c, "stock.update", "pharmacy", pid, { productId: c.req.param("productId"), qty, price });
  return c.json({ ok: true });
});

pharmacyRoutes.post("/products", async (c) => {
  const pid = await requirePharmacy(c);
  const b = await c.req.json().catch(() => ({})) as any;
  const name = String(b.name || "").trim();
  if (name.length < 3) return c.json({ error: "Nom de présentation requis (3 caractères min.)" }, 400);
  const id = uuid();
  await c.env.DB.prepare(
    "INSERT INTO products (id, name, dci, dosage, form, category, manufacturer, keywords) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, name.slice(0, 160), String(b.dci || "").slice(0, 120) || null, String(b.dosage || "").slice(0, 60) || null,
    String(b.form || "comprimé"), b.category === "prescription" ? "prescription" : "otc",
    String(b.manufacturer || "").slice(0, 120) || null, String(b.keywords || "").toLowerCase().slice(0, 200) || null).run();
  await audit(c, "product.create", "product", id, { byPharmacy: pid, name });
  return c.json({ productId: id }, 201);
});

// ---- file des commandes ------------------------------------------------------
pharmacyRoutes.get("/orders", async (c) => {
  const pid = await requirePharmacy(c);
  const status = c.req.query("status");
  const rows = (
    await c.env.DB.prepare(
      `SELECT o.id, o.code, o.status, o.total_fcfa, o.delivery_mode, o.payment_status, o.created_at,
              u.full_name AS clientName, o.delivery_district, o.prescription_id
       FROM orders o JOIN users u ON u.id = o.client_id
       WHERE o.pharmacy_id = ?1 ${status && ORDER_STATUS.includes(status) ? "AND o.status = ?2" : ""}
       ORDER BY o.created_at DESC LIMIT 200`
    ).bind(pid, ...(status && ORDER_STATUS.includes(status) ? [status] : [])).all<DBRow>()
  ).results;
  const counts = (await c.env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM orders WHERE pharmacy_id = ? GROUP BY status"
  ).bind(pid).all<DBRow>()).results;
  return c.json({ pharmacyId: pid, orders: rows, counts: Object.fromEntries(counts.map((r: any) => [r.status, r.n])) });
});

const ORDER_STATUS = ["pending", "accepted", "rejected", "clarification", "preparing", "ready", "in_delivery", "delivered", "cancelled"];

// détail + ordonnance (déchiffrée, réservée aux professionnels de la pharmacie)
pharmacyRoutes.get("/orders/:id", async (c) => {
  const pid = await requirePharmacy(c);
  const o = await c.env.DB.prepare(
    `SELECT o.*, u.full_name AS clientName, u.phone AS clientPhone FROM orders o
     JOIN users u ON u.id = o.client_id WHERE o.id = ?1 AND o.pharmacy_id = ?2`
  ).bind(c.req.param("id"), pid).first<DBRow>();
  if (!o) return c.json({ error: "Commande introuvable" }, 404);
  const items = (await c.env.DB.prepare("SELECT * FROM order_items WHERE order_id = ?").bind(o.id).all<DBRow>()).results;
  let prescription = null;
  if (o.prescription_id) {
    const p = await c.env.DB.prepare("SELECT id, status, ai_engine, ai_confidence, note, image_mime FROM prescriptions WHERE id = ?").bind(o.prescription_id).first<DBRow>();
    const pitems = (await c.env.DB.prepare("SELECT raw_text, normalized_name, dosage, qty, confidence, needs_clarification, clarified_text FROM prescription_items WHERE prescription_id = ?").bind(o.prescription_id).all<DBRow>()).results;
    prescription = { ...p, items: pitems };
  }
  const events = (await c.env.DB.prepare("SELECT action, detail, created_at FROM events WHERE entity = 'order' AND entity_id = ? ORDER BY created_at").bind(o.id).all<DBRow>()).results;
  return c.json({ order: o, items, prescription, events });
});

// image ordonnance : flux séparé (dechiffrement à la demande, accès journalisé)
pharmacyRoutes.get("/orders/:id/prescription-image", async (c) => {
  const pid = await requirePharmacy(c);
  const o = await c.env.DB.prepare("SELECT prescription_id FROM orders WHERE id = ?1 AND pharmacy_id = ?2").bind(c.req.param("id"), pid).first<DBRow>();
  if (!o?.prescription_id) return c.json({ error: "Aucune ordonnance attachée" }, 404);
  const p = await c.env.DB.prepare("SELECT encrypted_image, image_mime FROM prescriptions WHERE id = ?").bind(o.prescription_id).first<DBRow>();
  if (!p) return c.json({ error: "Ordonnance introuvable" }, 404);
  const secret = c.env.PRESCRIPTION_KEY || (c.env.ENV === "dev" ? "dev-prescription-key" : "");
  const dataUrl = await decryptText(p.encrypted_image, secret);
  await audit(c, "prescription.view", "prescription", o.prescription_id, { orderId: c.req.param("id") });
  const body = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return new Response(atob(body), { headers: { "content-type": p.image_mime, "cache-control": "no-store" } });
});

// ---- assignation d'un livreur (déclarée AVANT le gestionnaire générique
// /orders/:id/:action : en Hono, la première route déclarée gagne) -------------
pharmacyRoutes.post("/orders/:id/assign", async (c) => {
  const pid = await requirePharmacy(c);
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?1 AND pharmacy_id = ?2").bind(c.req.param("id"), pid).first<DBRow>();
  if (!o) return c.json({ error: "Commande introuvable" }, 404);
  if (["in_delivery", "delivered", "cancelled", "rejected"].includes((o as any).status as string))
    return c.json({ error: "Livraison déjà en cours ou commande fermée" }, 409);
  const b = await c.req.json().catch(() => ({})) as any;
  const courier = await c.env.DB.prepare(
    `SELECT cr.id, cr.status FROM couriers cr WHERE cr.id = ?1 AND cr.status = 'available'
     AND EXISTS (SELECT 1 FROM courier_zones z WHERE z.courier_id = cr.id AND z.district = ?2)`
  ).bind(String(b.courierId || ""), (o as any).delivery_district || "").first();
  if (!courier) return c.json({ error: "Livreur indisponible ou ne couvrant pas ce quartier" }, 404);
  const pickupCode = (randomToken(3).toUpperCase().replace(/[^A-Z0-9]/g, "") + Math.floor(Math.random() * 9000 + 1000)).slice(0, 6);
  const existing = await c.env.DB.prepare("SELECT id FROM deliveries WHERE order_id = ? AND status NOT IN ('delivered','failed')").bind(o.id).first();
  if (existing) return c.json({ error: "Une livraison est déjà assignée à cette commande" }, 409);
  const did = uuid();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO deliveries (id, order_id, courier_id, district, fee_fcfa, status, pickup_code, assigned_by) VALUES (?, ?, ?, ?, ?, 'assigned', ?, ?)"
    ).bind(did, o.id, courier.id, (o as any).delivery_district, (o as any).delivery_fee, pickupCode, (c.get("user") as any).id),
    c.env.DB.prepare("UPDATE couriers SET status = 'busy' WHERE id = ?").bind(courier.id),
    c.env.DB.prepare("UPDATE orders SET status = 'in_delivery', updated_at = datetime('now') WHERE id = ?").bind(o.id),
  ] as any);
  await event(c, "delivery", did, "assigned", "Livreur assigné par la pharmacie");
  await event(c, "order", o.id as string, "in_delivery");
  const courierUser = await c.env.DB.prepare("SELECT user_id FROM couriers WHERE id = ?").bind(courier.id).first<DBRow>();
  if (courierUser) await notify(c, courierUser.user_id, "Nouvelle mission", "Récupération et livraison d'une commande à " + ((o as any).delivery_district || "") + ".");
  await audit(c, "delivery.assign", "delivery", did, { courierId: courier.id });
  return c.json({ ok: true, deliveryId: did });
});

// ---- transitions professionnelles (générique, après les routes spécifiques)
pharmacyRoutes.post("/orders/:id/:action", async (c) => {
  const pid = await requirePharmacy(c);
  const action = c.req.param("action");
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?1 AND pharmacy_id = ?2").bind(c.req.param("id"), pid).first<DBRow>();
  if (!o) return c.json({ error: "Commande introuvable" }, 404);
  const b = await c.req.json().catch(() => ({})) as any;
  const clientNote = String(b.note || "").slice(0, 500);

  const transitions: Record<string, { from: string[]; to?: string; notifyTitle?: string; notifyBody?: string }> = {
    accept: { from: ["pending"], to: "accepted", notifyTitle: "Commande acceptée", notifyBody: "Votre commande a été vérifiée et acceptée par la pharmacie." },
    reject: { from: ["pending", "clarification"], to: "rejected", notifyTitle: "Commande refusée", notifyBody: clientNote || "La pharmacie n'a pas pu traiter cette commande." },
    clarify: { from: ["pending", "accepted"], to: "clarification", notifyTitle: "Clarification demandée", notifyBody: clientNote || "La pharmacie vous demande des précisions." },
    prepare: { from: ["accepted", "clarification"], to: "preparing", notifyTitle: "Préparation en cours", notifyBody: "Votre commande est en cours de préparation." },
    ready: { from: ["preparing"], to: "ready", notifyTitle: "Commande prête", notifyBody: "Votre commande est prête : présentez-vous à la pharmacie ou attendez la livraison." },
    handover: { from: ["ready"], to: "delivered", notifyTitle: "Commande remise", notifyBody: "Votre commande a été remise. Merci pour votre confiance." },
  };
  const t = transitions[action];
  if (!t) return c.json({ error: "Action inconnue" }, 400);
  if (!t.from.includes((o as any).status)) return c.json({ error: "Transition non autorisée depuis l'état : " + (o as any).status }, 409);
  if (["reject", "clarify"].includes(action) && !clientNote) return c.json({ error: "Motif / question requis pour le client" }, 400);

  if (action === "accept") {
    // validation professionnelle : le stock est sécurisé immédiatement
    // (réservation — les correspondances IA ne proposeront plus ces quantités)
    await decrementStock(c, (o as any).id);
  }
  await c.env.DB.prepare("UPDATE orders SET status = ?1, updated_at = datetime('now') WHERE id = ?2").bind(t.to, o.id).run();
  if (action === "reject" && (o as any).payment_status === "paid")
    await c.env.DB.prepare("UPDATE orders SET payment_status = 'refunded' WHERE id = ?").bind(o.id).run();
  await event(c, "order", o.id as string, action, clientNote || "");
  if (t.notifyTitle) await notify(c, String((o as any).client_id), t.notifyTitle, t.notifyBody || "");
  await audit(c, "order." + action, "order", o.id as string);
  return c.json({ ok: true, status: t.to });
});

async function decrementStock(c: any, orderId: string) {
  const items = (await c.env.DB.prepare("SELECT product_id, qty FROM order_items WHERE order_id = ?").bind(orderId).all()).results as any[];
  for (const it of items) {
    await c.env.DB.prepare("UPDATE pharmacy_stock SET qty = MAX(0, qty - ?), updated_at = datetime('now') WHERE product_id = ? AND pharmacy_id IN (SELECT pharmacy_id FROM orders WHERE id = ?)")
      .bind(it.qty, it.product_id, orderId).run();
  }
}

// ---- livreurs disponibles pour une zone (la pharmacie garde le contrôle) -----
pharmacyRoutes.get("/couriers", async (c) => {
  const district = c.req.query("district") || "";
  const rows = (
    await c.env.DB.prepare(
      `SELECT cr.id, cr.type, cr.vehicle, cr.city, cr.status, u.full_name AS courierName,
              cc.name AS companyName, z.fee_fcfa AS feeFcfa, z.district
       FROM courier_zones z
       JOIN couriers cr ON cr.id = z.courier_id
       JOIN users u ON u.id = cr.user_id
       LEFT JOIN courier_companies cc ON cc.id = cr.company_id
       WHERE z.district = ? AND cr.status = 'available' AND cr.city = 'Bamako'
         AND (cr.type != 'company' OR EXISTS (SELECT 1 FROM courier_companies x WHERE x.id = cr.company_id AND x.status = 'verified'))
       ORDER BY z.fee_fcfa LIMIT 30`
    ).bind(district).all<DBRow>()
  ).results;
  return c.json({ couriers: rows });
});

// ---- statistiques réelles ------------------------------------------------------
pharmacyRoutes.get("/stats", async (c) => {
  const pid = await requirePharmacy(c);
  const s = await c.env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM orders WHERE pharmacy_id = ?1 AND status = 'delivered') AS deliveredOrders,
       (SELECT COUNT(*) FROM orders WHERE pharmacy_id = ?1 AND status = 'pending') AS pendingOrders,
       (SELECT COALESCE(SUM(commission_amount), 0) FROM orders WHERE pharmacy_id = ?1 AND status IN ('delivered','in_delivery')) AS commissionsFcfa,
       (SELECT COALESCE(SUM(total_fcfa - commission_amount), 0) FROM orders WHERE pharmacy_id = ?1 AND status = 'delivered' AND payment_status = 'paid') AS revenuePaidFcfa,
       (SELECT COUNT(*) FROM pharmacy_stock WHERE pharmacy_id = ?1 AND qty > 0) AS stockedProducts,
       (SELECT COUNT(*) FROM pharmacy_stock WHERE pharmacy_id = ?1 AND qty <= low_stock_threshold) AS lowStockLines
     `
  ).bind(pid).first<DBRow>();
  return c.json({ pharmacyId: pid, ...s });
});
