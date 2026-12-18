// Parcours complet : client → ordonnance (IA démo) → panier → commande →
// pharmacie (accept/prepare/ready/assign) → livreur (pickup/livraison) → suivi
import { describe, expect, it } from "vitest";
import { Http, b64 } from "./http";

describe("parcours pharmaceutique complet", () => {
  it("de l'inscription du client à la livraison avec preuve", async () => {
    const { env } = await import("cloudflare:test");
    const db = (env as any).DB;

    // ── comptes
    const client = new Http();
    await client.register("client@test.pf", "Awa Traoré");
    const admin = new Http();
    await admin.register("admin@test.pf", "Admin Green Fad");
    await admin.logout();
    const addRole = async (email: string, role: string) => {
      const u = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
      await db.prepare("INSERT INTO user_roles (id, user_id, role) VALUES (?, ?, ?)")
        .bind(crypto.randomUUID(), u.id, role).run();
    };
    await addRole("admin@test.pf", "platform_admin");
    await admin.login("admin@test.pf");

    // ── création + vérification de la pharmacie, rattachement du pharmacien
    const ph = await admin.json("/api/admin/pharmacies", { body: { name: "Pharmacie Faladié", licenseNumber: "ML-AGR-2026-118", district: "Faladié" } });
    expect(ph.status).toBe(201);
    const pharmacyId = ph.body.pharmacyId;
    await admin.json("/api/admin/pharmacies/" + pharmacyId + "/verify", { body: {} });
    await admin.registerFor("pharma@test.pf", "Dr. Keïta");
    const staff = await admin.json("/api/admin/pharmacies/" + pharmacyId + "/staff", { body: { email: "pharma@test.pf" } });
    expect(staff.status).toBe(201);

    // ── catalogue et stocks réels de la pharmacie
    const pharma = new Http();
    await pharma.login("pharma@test.pf");
    const mkProduct = async (name: string, dci: string, dosage: string, category = "otc") => {
      const r = await pharma.json("/api/pharmacy/products", { body: { name, dci, dosage, category, form: "comprimé" } });
      expect(r.status).toBe(201);
      return r.body.productId as string;
    };
    const paraId = await mkProduct("Paracétamol 500 mg", "paracétamol", "500 mg");
    const amoxId = await mkProduct("Amoxicilline 500 mg", "amoxicilline", "500 mg", "prescription");
    const put = async (productId: string, qty: number, priceFcfa: number) => {
      const r = await pharma.json("/api/pharmacy/stock/" + productId, { method: "PUT", body: { qty, priceFcfa } });
      expect(r.status).toBe(200);
    };
    await put(paraId, 50, 500);
    await put(amoxId, 20, 2500);

    // ── le livreur crée son profil, sa zone et se déclare disponible
    const courier = new Http();
    await courier.register("courier@test.pf", "Moussa Livreur");
    await admin.logout();
    await admin.login("admin@test.pf");
    await admin.json("/api/admin/logistics/couriers", { body: { email: "courier@test.pf" } });
    await courier.json("/api/courier/profile", { body: { vehicle: "moto", city: "Bamako" } });
    await courier.json("/api/courier/zones/" + encodeURIComponent("Faladié") + "?fee=1500", { method: "PUT" });
    const av = await courier.json("/api/courier/availability", { body: { status: "available" } });
    expect(av.body.status).toBe("available");

    // ── le client scanne une ordonnance (moteur démo : OCR fourni)
    const ocr = b64({ items: [
      { rawText: "Paracétamol 500 mg", normalizedName: "paracetamol 500 mg", dosage: "500 mg", qty: 2, confidence: "high" },
      { rawText: "Amoxicilline 500 mg", normalizedName: "amoxicilline 500 mg", dosage: "500 mg", qty: 1, confidence: "high" },
      { rawText: "liiiii illisible", confidence: "low" },
    ] });
    const presc = await client.json("/api/app/prescriptions", {
      body: { image: "data:image/jpeg;base64," + btoa("fakeimage") + "__DEMO_OCR__:" + ocr, mime: "image/jpeg" },
    });
    expect(presc.status).toBe(201);
    expect(presc.body.engine).toBe("assisted-mock");
    expect(presc.body.items.length).toBe(3);
    expect(presc.body.items[2].needs_clarification).toBe(1);
    const prescriptionId = presc.body.prescriptionId;

    // l'ordonnance est chiffrée en base : ni l'image, ni le texte source en clair
    const row = await db.prepare("SELECT encrypted_image FROM prescriptions WHERE id = ?").bind(prescriptionId).first();
    expect(String(row.encrypted_image).startsWith("data:")).toBe(false);
    expect(String(row.encrypted_image).includes("fakeimage")).toBe(false);

    // ── correspondances : panier depuis les stocks réels uniquement
    const match = await client.json("/api/app/prescriptions/" + prescriptionId + "/match");
    expect(match.status).toBe(200);
    expect(match.body.carts.length).toBeGreaterThan(0);
    const cart = match.body.carts[0];
    expect(cart.pharmacyId).toBe(pharmacyId);
    expect(cart.itemsTotalFcfa).toBe(2 * 500 + 2500); // prix RÉELS (aucun prix inventé)
    expect(cart.lines.length).toBe(2);

    // ── commande avec livraison à Faladié
    const order = await client.json("/api/app/orders", {
      body: {
        pharmacyId, prescriptionId,
        items: [{ productId: paraId, qty: 2 }, { productId: amoxId, qty: 1 }],
        deliveryMode: "delivery", deliveryDistrict: "Faladié", deliveryAddress: "Rue 12, porte jaune",
        paymentMethod: "orange_money",
      },
    });
    expect(order.status).toBe(201);
    expect(order.body.code).toMatch(/^PF-/);
    expect(order.body.itemsTotal).toBe(3500);
    expect(order.body.deliveryFee).toBe(1500); // tarif réel du livreur, pas le défaut
    const orderId = order.body.orderId;

    // ── la pharmacie valide professionnellement, prépare, déclare prête
    const pAct = async (action: string, note?: string) => pharma.json("/api/pharmacy/orders/" + orderId + "/" + action, { body: { note } });
    expect((await pAct("accept")).body.status).toBe("accepted");
    // stock sécurisé dès l'acceptation : 50 - 2 = 48
    const stockAfter = await pharma.json("/api/pharmacy/stock");
    expect(stockAfter.body.stock.find((s: any) => s.productId === paraId).qty).toBe(48);
    expect((await pAct("prepare")).body.status).toBe("preparing");
    expect((await pAct("ready")).body.status).toBe("ready");

    // ── assignation du livreur couvrant Faladié
    const couriers = await pharma.json("/api/pharmacy/couriers?district=" + encodeURIComponent("Faladié"));
    expect(couriers.body.couriers.length).toBe(1);
    const assigned = await pharma.json("/api/pharmacy/orders/" + orderId + "/assign", { body: { courierId: couriers.body.couriers[0].id } });
    expect(assigned.status).toBe(200);

    // ── le livreur exécute la mission avec preuve de livraison
    const missions = await courier.json("/api/courier/missions");
    const mission = missions.body.missions[0];
    expect(mission.status).toBe("assigned");
    expect(mission.orderCode).toBe(order.body.code);
    // confidentialité : la mission n'expose ni médicament ni ordonnance
    expect(JSON.stringify(missions.body)).not.toContain("Paracétamol");
    expect(JSON.stringify(missions.body)).not.toContain("prescription");
    expect((await courier.json("/api/courier/missions/" + mission.id + "/accept", { body: {} })).status).toBe(200);
    expect((await courier.json("/api/courier/missions/" + mission.id + "/pickup", { body: {} })).status).toBe(200);
    expect((await courier.json("/api/courier/missions/" + mission.id + "/in-transit", { body: {} })).status).toBe(200);
    const deliver = await courier.json("/api/courier/missions/" + mission.id + "/deliver", { body: { proof: "ABCD" } });
    expect(deliver.body.status).toBe("delivered");
    // preuve obligatoire
    expect((await courier.json("/api/courier/missions/" + mission.id + "/deliver", { body: { proof: "ABCD" } })).status).toBe(409);

    // ── le client voit la commande livrée + timeline complète
    const detail = await client.json("/api/app/orders/" + orderId);
    expect(detail.body.order.status).toBe("delivered");
    expect(detail.body.delivery.status).toBe("delivered");
    const actions = detail.body.events.map((e: any) => e.action);
    for (const step of ["created", "accept", "prepare", "ready", "in_delivery", "pickup", "in-transit", "deliver"]) {
      expect(actions).toContain(step);
    }

    // ── le livreur redevient disponible
    const me = (await courier.json("/api/courier/me")).body;
    expect(me.courier.status).toBe("available");

    // ── indicateurs RÉELS de l'administration
    const stats = await admin.json("/api/admin/stats");
    expect(stats.body.totalOrders).toBe(1);
    expect(stats.body.deliveredOrders).toBe(1);
    expect(stats.body.commissionsFcfa).toBe(350); // 10 % de 3500
    expect(stats.body.prescriptions).toBe(1);
  });

  it("annulation par le client + notification pharmacie", async () => {
    // setup minimal réutilisé : pharmacie + stock
    const { env } = await import("cloudflare:test");
    const db = (env as any).DB;
    const admin = new Http();
    await admin.login("admin@test.pf");
    const ph = await admin.json("/api/admin/pharmacies", { body: { name: "Pharmacie Kalaban", licenseNumber: "ML-KAL-1", district: "Kalaban Coura" } });
    expect(ph.status, "création pharmacie : " + JSON.stringify(ph.body)).toBe(201);
    await admin.json("/api/admin/pharmacies/" + ph.body.pharmacyId + "/verify", { body: {} });
    const u = await db.prepare("SELECT id FROM users WHERE email = ?").bind("pharma@test.pf").first();
    await db.prepare("INSERT OR IGNORE INTO pharmacy_users (id, pharmacy_id, user_id) VALUES (?, ?, ?)")
      .bind(crypto.randomUUID(), ph.body.pharmacyId, u.id).run();
    const pharma = new Http();
    await pharma.login("pharma@test.pf");
    const mkProd = await pharma.json("/api/pharmacy/products", { body: { name: "Vitamine C 1g", dci: "acide ascorbique", dosage: "1 g" } });
    expect(mkProd.status).toBe(201);
    const prod = mkProd.body.productId;
    const putStock = await pharma.json("/api/pharmacy/stock/" + prod, { method: "PUT", body: { qty: 30, priceFcfa: 750, pharmacyId: ph.body.pharmacyId } });
    expect(putStock.status).toBe(200);

    const client = new Http();
    await client.register("client2@test.pf", "Fatou Diallo");
    const ord = await client.json("/api/app/orders", { body: { pharmacyId: ph.body.pharmacyId, items: [{ productId: prod, qty: 3 }], deliveryMode: "pickup" } });
    expect(ord.status, "commande : " + JSON.stringify(ord.body)).toBe(201);
    const cancel = await client.json("/api/app/orders/" + ord.body.orderId + "/cancel", { method: "POST" });
    expect(cancel.body.ok).toBe(true);
    const detail = await client.json("/api/app/orders/" + ord.body.orderId);
    expect(detail.body.order.status).toBe("cancelled");
    // la pharmacie est notifiée (cible explicite : le pharmacien exerce dans 2 pharmacies)
    const notifs = await pharma.json("/api/pharmacy/orders?pharmacyId=" + ph.body.pharmacyId);
    expect(notifs.body.counts.cancelled).toBe(1);
    // le stock n'a pas été touché (jamais acceptée)
    const stock = (await pharma.json("/api/pharmacy/stock?pharmacyId=" + ph.body.pharmacyId)).body.stock.find((s: any) => s.productId === prod);
    expect(stock.qty).toBe(30);
  });
});
