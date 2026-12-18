// ============================================================
// /api/app — espace client : ordonnances, correspondances IA,
// commandes (avec ou sans ordonnance), suivi, historique.
// L'IA est OPTIONNELLE : tout le parcours existe en manuel.
// ============================================================
import { Hono } from "hono";
import type { PfEnv, DBRow } from "../types";
import { uuid } from "../lib/crypto";
import { encryptText } from "../lib/crypto";
import { requireRole } from "../lib/auth";
import { audit, event, notify } from "../lib/audit";
import { analyzePrescription, matchCatalog, sanitizeAnalyzed, type MatchLine } from "../lib/ai";


export const appRoutes = new Hono<PfEnv>();
appRoutes.use("*", requireRole("customer"));

const MAX_IMAGE_CHARS = 2_200_000; // ~1,6 Mo d'image utile en base64
const VALID_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

// ---- ordonnances ------------------------------------------------------------
appRoutes.post("/prescriptions", async (c) => {
  const user: any = c.get("user");
  const b = await c.req.json().catch(() => ({})) as any;
  const image = String(b.image || "");
  const mime = String(b.mime || "image/jpeg");
  if (!image.startsWith("data:")) return c.json({ error: "Image manquante" }, 400);
  if (!VALID_MIME.has(mime)) return c.json({ error: "Format d'ordonnance non accepté (JPEG, PNG, WebP)" }, 415);
  if (image.length > MAX_IMAGE_CHARS) return c.json({ error: "Image trop volumineuse — capturez l'ordonnance plus serré" }, 413);
  const secret = c.env.PRESCRIPTION_KEY || (c.env.ENV === "dev" ? "dev-prescription-key" : "");
  if (!secret) return c.json({ error: "Chiffrement indisponible sur cet environnement" }, 503);
  const encrypted = await encryptText(image, secret);
  const id = uuid();
  await c.env.DB.prepare(
    "INSERT INTO prescriptions (id, client_id, encrypted_image, image_mime, status) VALUES (?, ?, ?, ?, 'uploaded')"
  ).bind(id, user.id, encrypted, mime).run();
  await audit(c, "prescription.upload", "prescription", id, { client: user.id });
  // analyse automatique (le client peut ensuite tout relire et corriger)
  const analysis = await analyzePrescription(c.env, image);
  const engine = analysis.engine;
  const confidence = analysis.items.length
    ? analysis.items.reduce((s, i) => s + (i.confidence === "high" ? 1 : i.confidence === "medium" ? 0.6 : 0.15), 0) / analysis.items.length
    : 0;
  const status = analysis.items.length ? "analyzed" : "uploaded";
  await c.env.DB.prepare("UPDATE prescriptions SET status = ?, ai_engine = ?, ai_confidence = ?, note = ? WHERE id = ?")
    .bind(status, engine, Math.round(confidence * 100) / 100, analysis.note, id).run();
  for (const it of analysis.items) {
    await c.env.DB.prepare(
      "INSERT INTO prescription_items (id, prescription_id, raw_text, normalized_name, dosage, qty, confidence, needs_clarification) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(uuid(), id, it.rawText, it.normalizedName, it.dosage, it.qty, it.confidence, it.needsClarification ? 1 : 0).run();
  }
  const items = (await c.env.DB.prepare("SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY created_at").bind(id).all<DBRow>()).results;
  return c.json({ prescriptionId: id, status, engine, note: analysis.note, items }, 201);
});

// correspondances catalogue + panier proposé pour une ordonnance
appRoutes.get("/prescriptions/:id/match", async (c) => {
  const user: any = c.get("user");
  const pid = c.req.param("id");
  const presc = await c.env.DB.prepare("SELECT * FROM prescriptions WHERE id = ? AND client_id = ?").bind(pid, user.id).first();
  if (!presc) return c.json({ error: "Ordonnance introuvable" }, 404);
  let items = (await c.env.DB.prepare("SELECT * FROM prescription_items WHERE prescription_id = ? ORDER BY created_at").bind(pid).all<DBRow>()).results;
  if (!items.length) return c.json({ error: "Aucune ligne analysée : utilisez la saisie assistée" }, 409);
  const lines: MatchLine[] = items.map((i: any) => ({
    itemId: i.id, rawText: i.clarified_text || i.raw_text, normalizedName: i.normalized_name || i.raw_text,
    dosage: i.dosage || "", qty: i.qty,
    confidence: i.needs_clarification ? "low" : (i.confidence || "low"),
    needsClarification: !!i.needs_clarification, candidates: [],
  }));
  const res = await matchCatalog(c.env, lines, "Bamako");
  return c.json({ prescriptionId: pid, ...res });
});

// clarification / correction d'une ligne lue par l'IA (le client garde la main)
appRoutes.patch("/prescriptions/:pid/items/:itemId", async (c) => {
  const user: any = c.get("user");
  const pid = c.req.param("pid");
  const presc = await c.env.DB.prepare("SELECT id FROM prescriptions WHERE id = ? AND client_id = ?").bind(pid, user.id).first();
  if (!presc) return c.json({ error: "Ordonnance introuvable" }, 404);
  const b = await c.req.json().catch(() => ({})) as any;
  const text = String(b.text || "").trim();
  const qtyRaw = parseInt(String(b.qty ?? "1"), 10);
  if (!text) return c.json({ error: "Texte corrigé requis" }, 400);
  const qty = Number.isFinite(qtyRaw) ? Math.max(1, Math.min(99, qtyRaw)) : 1;
  await c.env.DB.prepare(
    "UPDATE prescription_items SET clarified_text = ?, qty = ?, needs_clarification = 0 WHERE id = ? AND prescription_id = ?"
  ).bind(text.slice(0, 240), qty, c.req.param("itemId"), pid).run();
  await audit(c, "prescription.clarify", "prescription", pid);
  return c.json({ ok: true });
});

// saisie assistée : ajout de lignes en manuel sur une ordonnance existante
appRoutes.post("/prescriptions/:id/items", async (c) => {
  const user: any = c.get("user");
  const pid = c.req.param("id");
  const presc = await c.env.DB.prepare("SELECT id FROM prescriptions WHERE id = ? AND client_id = ?").bind(pid, user.id).first();
  if (!presc) return c.json({ error: "Ordonnance introuvable" }, 404);
  const b = await c.req.json().catch(() => ({})) as any;
  const lines = Array.isArray(b.lines) ? b.lines : [];
  const added: DBRow[] = [];
  for (const l of sanitizeAnalyzed(lines.map((x: any) => ({ ...x, confidence: "high" })))) {
    const iid = uuid();
    await c.env.DB.prepare(
      "INSERT INTO prescription_items (id, prescription_id, raw_text, normalized_name, dosage, qty, confidence, needs_clarification) VALUES (?, ?, ?, ?, ?, ?, 'high', 0)"
    ).bind(iid, pid, l.rawText, l.normalizedName, l.dosage, l.qty).run();
    added.push({ id: iid, raw_text: l.rawText, dosage: l.dosage, qty: l.qty, confidence: "high", needs_clarification: 0 });
  }
  if (!added.length) return c.json({ error: "Aucune ligne valide fournie" }, 400);
  return c.json({ items: added }, 201);
});

// ---- recherche manuelle complète (sans ordonnance, sans IA) ------------------
appRoutes.get("/search", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const city = c.req.query("city") || "Bamako";
  if (q.length < 2) return c.json({ error: "Recherche : 2 caractères minimum" }, 400);
  const { scoreMatch } = await import("../lib/ai");
  const rows = (
    await c.env.DB.prepare(
      `SELECT p.id, p.name, p.dci, p.dosage, p.form, p.category, ph.id AS pharmacyId, ph.name AS pharmacyName,
              ph.district, s.qty, s.price_fcfa AS priceFcfa
       FROM pharmacy_stock s
       JOIN products p ON p.id = s.product_id
       JOIN pharmacies ph ON ph.id = s.pharmacy_id
       WHERE ph.status = 'verified' AND s.qty > 0 AND ph.city = ?1`
    ).bind(city).all<DBRow>()
  ).results
    .map((r: any) => ({ ...r, score: scoreMatch(q, r.name, r.dci, r.dosage) }))
    .filter((r) => r.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.priceFcfa - b.priceFcfa)
    .slice(0, 40);
  return c.json({ results: rows });
});

// ---- commandes ---------------------------------------------------------------
const ORDER_STATUSES = ["pending", "accepted", "rejected", "clarification", "preparing", "ready", "in_delivery", "delivered", "cancelled"];

export function orderCode(): string {
  return "PF-" + crypto.randomUUID().slice(0, 6).toUpperCase();
}

appRoutes.post("/orders", async (c) => {
  const user: any = c.get("user");
  const b = await c.req.json().catch(() => ({})) as any;
  const pharmacyId = String(b.pharmacyId || "");
  const deliveryMode = b.deliveryMode === "delivery" ? "delivery" : "pickup";
  const items: { productId: string; qty: number }[] = Array.isArray(b.items)
    ? b.items.filter((i: any) => i && i.productId && parseInt(i.qty, 10) > 0).map((i: any) => ({ productId: String(i.productId), qty: Math.min(99, parseInt(i.qty, 10)) }))
    : [];
  const prescriptionId = b.prescriptionId ? String(b.prescriptionId) : null;
  if (!pharmacyId || !items.length) return c.json({ error: "Pharmacie et articles requis" }, 400);
  const pharmacy = await c.env.DB.prepare("SELECT * FROM pharmacies WHERE id = ? AND status = 'verified'").bind(pharmacyId).first();
  if (!pharmacy) return c.json({ error: "Pharmacie non disponible" }, 404);
  if (deliveryMode === "delivery" && (!b.deliveryDistrict || !String(b.deliveryAddress || "").trim()))
    return c.json({ error: "Quartier et adresse de livraison requis" }, 400);

  // prix et stock : uniquement les lignes réelles de CETTE pharmacie
  const stockRows = (await c.env.DB.prepare(
    `SELECT s.product_id, p.name, p.dosage, s.qty, s.price_fcfa FROM pharmacy_stock s
     JOIN products p ON p.id = s.product_id WHERE s.pharmacy_id = ?1 AND s.product_id IN (${items.map((_, i) => "?").join(",")})`
  ).bind(pharmacyId, ...items.map((i) => i.productId)).all<DBRow>()).results;
  const stockMap = new Map(stockRows.map((r) => [r.product_id, r]));

  let itemsTotal = 0;
  const lines: { productId: string; name: string; dosage: string; qty: number; unit: number }[] = [];
  for (const it of items) {
    const s: any = stockMap.get(it.productId);
    if (!s || s.qty < it.qty) return c.json({ error: "Stock insuffisant ou produit indisponible : " + (s?.name ?? it.productId) }, 409);
    itemsTotal += s.price_fcfa * it.qty;
    lines.push({ productId: it.productId, name: s.name, dosage: s.dosage || "", qty: it.qty, unit: s.price_fcfa });
  }

  // frais de livraison : zone du livreur si déclarée, sinon tarif plateforme par défaut
  let deliveryFee = 0;
  if (deliveryMode === "delivery") {
    const zone = await c.env.DB.prepare(
      `SELECT fee_fcfa FROM courier_zones z JOIN couriers cr ON cr.id = z.courier_id
       WHERE z.district = ? AND cr.status != 'offline' AND cr.city = ? LIMIT 1`
    ).bind(String(b.deliveryDistrict), pharmacy.city).first();
    const def = parseInt(c.env.DEFAULT_DELIVERY_FEE || "1000", 10);
    deliveryFee = zone ? (zone as any).fee_fcfa : def;
  }

  const rate = (pharmacy as any).commission_rate ?? parseFloat(c.env.DEFAULT_COMMISSION_RATE || "10");
  const total = itemsTotal + deliveryFee;
  const id = uuid();
  const code = orderCode();
  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO orders (id, code, client_id, pharmacy_id, prescription_id, status, items_total_fcfa, total_fcfa,
        delivery_mode, delivery_district, delivery_address, delivery_fee, commission_rate, commission_amount, note)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, code, user.id, pharmacyId, prescriptionId, itemsTotal, total, deliveryMode,
      b.deliveryDistrict || null, b.deliveryAddress || null, deliveryFee, rate, Math.round(itemsTotal * rate) / 100, b.note || null),
    ...lines.map((l) =>
      c.env.DB.prepare(
        "INSERT INTO order_items (id, order_id, product_id, name_snapshot, dosage, qty, unit_price, subtotal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(uuid(), id, l.productId, l.name, l.dosage, l.qty, l.unit, l.unit * l.qty)),
    // paiement enregistré (mobile money : confirme via webhook opérateur ; cash : à la remise)
    c.env.DB.prepare("INSERT INTO payments (id, order_id, amount, method, status) VALUES (?, ?, ?, ?, 'pending')")
      .bind(uuid(), id, total, ["orange_money", "moov", "cash"].includes(b.paymentMethod) ? b.paymentMethod : "cash"),
  ];
  await c.env.DB.batch(stmts as any);
  await event(c, "order", id, "created", code + " — " + lines.length + " article(s)");
  if (prescriptionId) await c.env.DB.prepare("UPDATE prescriptions SET status = 'attached' WHERE id = ? AND client_id = ?").bind(prescriptionId, user.id).run();
  await audit(c, "order.create", "order", id, { pharmacyId, total });
  return c.json({ orderId: id, code, total, itemsTotal, deliveryFee }, 201);
});

appRoutes.get("/orders", async (c) => {
  const user: any = c.get("user");
  const rows = (
    await c.env.DB.prepare(
      `SELECT o.id, o.code, o.status, o.total_fcfa, o.delivery_mode, o.payment_status, o.created_at,
              ph.name AS pharmacyName
       FROM orders o JOIN pharmacies ph ON ph.id = o.pharmacy_id
       WHERE o.client_id = ? ORDER BY o.created_at DESC LIMIT 100`
    ).bind(user.id).all<DBRow>()
  ).results;
  return c.json({ orders: rows });
});

appRoutes.get("/orders/:id", async (c) => {
  const user: any = c.get("user");
  const o = await c.env.DB.prepare(
    `SELECT o.*, ph.name AS pharmacyName, ph.address AS pharmacyAddress, ph.district AS pharmacyDistrict
     FROM orders o JOIN pharmacies ph ON ph.id = o.pharmacy_id WHERE o.id = ? AND o.client_id = ?`
  ).bind(c.req.param("id"), user.id).first<DBRow>();
  if (!o) return c.json({ error: "Commande introuvable" }, 404);
  const items = (await c.env.DB.prepare("SELECT * FROM order_items WHERE order_id = ?").bind(o.id).all<DBRow>()).results;
  const delivery = (await c.env.DB.prepare(
    `SELECT d.status, d.courier_id, d.fee_fcfa, d.picked_up_at, d.delivered_at, cr.id AS courierId
     FROM deliveries d LEFT JOIN couriers cr ON cr.id = d.courier_id WHERE d.order_id = ? ORDER BY d.created_at DESC LIMIT 1`
  ).bind(o.id).first()) || null;
  const events = (await c.env.DB.prepare("SELECT action, detail, created_at FROM events WHERE entity = 'order' AND entity_id = ? ORDER BY created_at").bind(o.id).all<DBRow>()).results;
  return c.json({ order: o, items, delivery, events });
});

appRoutes.post("/orders/:id/cancel", async (c) => {
  const user: any = c.get("user");
  const o = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ? AND client_id = ?").bind(c.req.param("id"), user.id).first();
  if (!o) return c.json({ error: "Commande introuvable" }, 404);
  if (!["pending", "accepted", "clarification"].includes((o as any).status))
    return c.json({ error: "Cette commande est déjà en préparation : contactez la pharmacie" }, 409);
  await c.env.DB.prepare("UPDATE orders SET status = 'cancelled', cancel_reason = 'annulee_par_client', updated_at = datetime('now') WHERE id = ?")
    .bind(o.id).run();
  await event(c, "order", o.id as string, "cancelled", "Annulation par le client");
  await audit(c, "order.cancel", "order", o.id as string);
  const pharmacyAdmins = (await c.env.DB.prepare("SELECT user_id FROM pharmacy_users WHERE pharmacy_id = ?").bind((o as any).pharmacy_id).all<DBRow>()).results;
  for (const pu of pharmacyAdmins) await notify(c, pu.user_id, "Commande annulée", "Le client a annulé la commande " + (o as any).code + ".");
  return c.json({ ok: true });
});

// ---- notifications -----------------------------------------------------------
appRoutes.get("/notifications", async (c) => {
  const user: any = c.get("user");
  const rows = (await c.env.DB.prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50").bind(user.id).all<DBRow>()).results;
  await c.env.DB.prepare("UPDATE notifications SET read = 1 WHERE user_id = ?").bind(user.id).run();
  return c.json({ notifications: rows });
});
