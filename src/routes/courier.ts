// ============================================================
// /api/courier — espace logistique
// Les livreurs ne voient JAMAIS les ordonnances ni les articles :
// seuls les éléments nécessaires à la mission (adresse, quartier,
// contact, code de récupération) sont exposés.
// ============================================================
import { Hono } from "hono";
import type { PfEnv, DBRow } from "../types";
import { uuid } from "../lib/crypto";
import { requireRole } from "../lib/auth";
import { audit, event, notify } from "../lib/audit";


export const courierRoutes = new Hono<PfEnv>();
courierRoutes.use("*", requireRole("courier"));

async function myCourier(c: any): Promise<DBRow | null> {
  const user: any = c.get("user");
  return (await c.env.DB.prepare("SELECT * FROM couriers WHERE user_id = ?").bind(user.id).first()) as DBRow | null;
}

// profil professionnel
courierRoutes.get("/me", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ courier: null }, 200);
  const zones = (await c.env.DB.prepare("SELECT district, fee_fcfa FROM courier_zones WHERE courier_id = ?").bind(cr.id).all<DBRow>()).results;
  return c.json({ courier: { ...cr, zones } });
});

courierRoutes.post("/profile", async (c) => {
  const user: any = c.get("user");
  const existing = await myCourier(c);
  const b = await c.req.json().catch(() => ({})) as any;
  const vehicle = ["moto", "tricycle", "voiture", "velo"].includes(b.vehicle) ? b.vehicle : "moto";
  const city = String(b.city || "Bamako").slice(0, 60);
  if (existing) {
    await c.env.DB.prepare("UPDATE couriers SET vehicle = ?, city = ? WHERE id = ?").bind(vehicle, city, existing.id).run();
    await audit(c, "courier.profile.update", "courier", existing.id);
    return c.json({ ok: true });
  }
  const id = uuid();
  await c.env.DB.prepare("INSERT INTO couriers (id, user_id, type, vehicle, city) VALUES (?, ?, 'independent', ?, ?)")
    .bind(id, user.id, vehicle, city).run();
  await audit(c, "courier.profile.create", "courier", id);
  return c.json({ ok: true, courierId: id }, 201);
});

// zones de couverture + tarifs (district par district)
courierRoutes.put("/zones/:district", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ error: "Créez votre profil livreur d'abord" }, 409);
  const district = c.req.param("district").slice(0, 80);
  const fee = parseFloat(String(c.req.query("fee") || (c.req.header("x-fee") || ""))) || 1000;
  await c.env.DB.prepare(
    `INSERT INTO courier_zones (id, courier_id, city, district, fee_fcfa) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(courier_id, district) DO UPDATE SET fee_fcfa = excluded.fee_fcfa`
  ).bind(uuid(), cr.id, cr.city, district, Math.max(0, fee)).run();
  return c.json({ ok: true });
});

courierRoutes.delete("/zones/:district", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ error: "Profil livreur requis" }, 409);
  await c.env.DB.prepare("DELETE FROM courier_zones WHERE courier_id = ? AND district = ?").bind(cr.id, c.req.param("district")).run();
  return c.json({ ok: true });
});

// disponibilité
courierRoutes.post("/availability", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ error: "Profil livreur requis" }, 409);
  const b = await c.req.json().catch(() => ({})) as any;
  const status = ["available", "busy", "offline"].includes(b.status) ? b.status : "offline";
  await c.env.DB.prepare("UPDATE couriers SET status = ? WHERE id = ?").bind(status, cr.id).run();
  await audit(c, "courier.availability", "courier", cr.id, { status });
  return c.json({ ok: true, status });
});

// missions
courierRoutes.get("/missions", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ missions: [] });
  const rows = (
    await c.env.DB.prepare(
      `SELECT d.id, d.status, d.district, d.fee_fcfa, d.pickup_code, d.picked_up_at, d.delivered_at,
              o.code AS orderCode, ph.name AS pharmacyName, ph.address AS pickupAddress, ph.phone AS pharmacyPhone,
              o.delivery_address AS deliveryAddress, o.total_fcfa
       FROM deliveries d
       JOIN orders o ON o.id = d.order_id
       JOIN pharmacies ph ON ph.id = o.pharmacy_id
       WHERE d.courier_id = ? ORDER BY d.created_at DESC LIMIT 50`
    ).bind(cr.id).all<DBRow>()
  ).results;
  // confidentialité : aucun article, aucune ordonnance n'est exposé ici
  return c.json({ missions: rows });
});

courierRoutes.post("/missions/:id/:action", async (c) => {
  const cr = await myCourier(c);
  if (!cr) return c.json({ error: "Profil livreur requis" }, 409);
  const d = await c.env.DB.prepare(
    "SELECT d.*, o.delivery_mode, o.delivery_address, o.delivery_district FROM deliveries d JOIN orders o ON o.id = d.order_id WHERE d.id = ? AND d.courier_id = ?"
  ).bind(c.req.param("id"), cr.id).first<DBRow>();
  if (!d) return c.json({ error: "Mission introuvable" }, 404);
  const action = c.req.param("action");
  const b = await c.req.json().catch(() => ({})) as any;
  const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);

  const flow: Record<string, { from: string[]; to: string; field?: string; orderStatus?: string }> = {
    accept: { from: ["assigned"], to: "accepted" },
    pickup: { from: ["accepted"], to: "picked_up", field: "picked_up_at", orderStatus: "in_delivery" },
    "in-transit": { from: ["picked_up"], to: "in_transit", orderStatus: "in_delivery" },
    deliver: { from: ["picked_up", "in_transit"], to: "delivered", field: "delivered_at", orderStatus: "delivered" },
    fail: { from: ["assigned", "accepted", "picked_up", "in_transit"], to: "failed", field: "failed_at" },
  };
  const step = flow[action];
  if (!step) return c.json({ error: "Action inconnue" }, 400);
  if (!(step.from as string[]).includes(d.status as string)) return c.json({ error: "Transition non autorisée depuis l'état : " + d.status }, 409);

  // preuve de livraison obligatoire : code destinataire remis par le client
  if (action === "deliver") {
    const proof = String(b.proof || "").trim().toUpperCase();
    if (proof.length < 4) return c.json({ error: "Code de réception du destinataire requis (4 caractères)" }, 400);
    await c.env.DB.prepare("UPDATE deliveries SET proof_type = 'recipient_code', proof_note = ? WHERE id = ?").bind(proof, d.id).run();
  }
  if (action === "fail" && !String(b.reason || "").trim())
    return c.json({ error: "Motif d'échec requis" }, 400);

  const stmts: any[] = [
    c.env.DB.prepare(`UPDATE deliveries SET status = ?1${step.field ? ", " + step.field + " = datetime('now')" : ""}${action === "fail" ? ", fail_reason = ?3" : ""} WHERE id = ?2`)
      .bind(step.to, d.id, ...(action === "fail" ? [String(b.reason).slice(0, 300)] : [])),
    c.env.DB.prepare("UPDATE couriers SET status = CASE WHEN ?1 IN ('delivered','failed') THEN 'available' ELSE 'busy' END WHERE id = ?2")
      .bind(step.to, cr.id),
  ];
  if (action === "deliver") {
    // paiement cash : marqué payé à la remise ; décrément du stock déjà fait à la validation pharmacie
    stmts.push(c.env.DB.prepare("UPDATE orders SET status = 'delivered', payment_status = CASE WHEN payment_method = 'cash' THEN 'paid' ELSE payment_status END, updated_at = datetime('now') WHERE id = ?").bind(d.order_id));
    stmts.push(c.env.DB.prepare("UPDATE payments SET status = 'paid', updated_at = datetime('now') WHERE order_id = ? AND method = 'cash' AND status = 'pending'").bind(d.order_id));
  } else if (step.orderStatus) {
    stmts.push(c.env.DB.prepare("UPDATE orders SET status = ?1, updated_at = datetime('now') WHERE id = ?2").bind(step.orderStatus, d.order_id));
  }
  await c.env.DB.batch(stmts);
  await event(c, "delivery", d.id as string, action, action === "fail" ? String(b.reason || "") : undefined);
  // traçabilité côté commande : le client voit le parcours de sa livraison
  await event(c, "order", d.order_id as string, action, action === "fail" ? String(b.reason || "") : undefined);
  if (action === "deliver" || action === "fail") {
    const client = await c.env.DB.prepare("SELECT client_id FROM orders WHERE id = ?").bind(d.order_id).first<DBRow>();
    if (client) await notify(c, client.client_id, action === "deliver" ? "Commande livrée" : "Livraison interrompue",
      action === "deliver" ? "Votre commande a été livrée. Le livreur a confirmé avec votre code de réception." : "La livraison n'a pas abouti : " + String(b.reason || "") + ". La pharmacie vous contacte.");
  }
  await audit(c, "delivery." + action, "delivery", d.id as string);
  return c.json({ ok: true, status: step.to });
});
