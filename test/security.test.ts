// Sécurité : isolation pharmacie, rôles, confidentialité des ordonnances
import { describe, expect, it } from "vitest";
import { Http } from "./http";

describe("sécurité et isolation", () => {
  it("401 sans session, 403 pour un mauvais rôle", async () => {
    const noAuth = await new Http().json("/api/pharmacy/orders");
    expect(noAuth.status).toBe(401);
    const customer = new Http();
    await customer.register("simple@test.pf", "Client Simple");
    expect((await customer.json("/api/pharmacy/orders")).status).toBe(403);
    expect((await customer.json("/api/admin/stats")).status).toBe(403);
    expect((await customer.json("/api/courier/missions")).status).toBe(403);
  });

  it("mot de passe faux : même message que compte inconnu (pas d'énumération)", async () => {
    await new Http().register("pw@test.pf", "PW Test");
    const wrong = await new Http().login("pw@test.pf", "mauvais-mot-de-passe");
    const unknown = await new Http().login("inconnu@test.pf", "peu-importe");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it("un pharmacien ne voit ni les commandes ni l'ordonnance d'une autre pharmacie", async () => {
    const { env } = await import("cloudflare:test");
    const db = (env as any).DB;

    // deux pharmacies vérifiées, chacune avec son pharmacien
    const mk = async (name: string, email: string, district: string) => {
      const admin = new Http();
      await admin.register("admin-" + name + "@t.pf", "Admin " + name);
      await admin.logout();
      const u = await db.prepare("SELECT id FROM users WHERE email = ?").bind("admin-" + name + "@t.pf").first();
      await db.prepare("INSERT INTO user_roles (id, user_id, role) VALUES (?, ?, 'platform_admin')").bind(crypto.randomUUID(), u.id).run();
      await admin.login("admin-" + name + "@t.pf");
      const ph = await admin.json("/api/admin/pharmacies", { body: { name, licenseNumber: "ML-" + name, district } });
      await admin.json("/api/admin/pharmacies/" + ph.body.pharmacyId + "/verify", { body: {} });
      await admin.registerFor(email, "Pharmacien " + name);
      await admin.json("/api/admin/pharmacies/" + ph.body.pharmacyId + "/staff", { body: { email } });
      return ph.body.pharmacyId as string;
    };
    const phA = await mk("IsoA", "isoa@t.pf", "Badalabougou");
    await mk("IsoB", "isob@t.pf", "Niaréla");

    // le pharmacien A crée produit + stock
    const a = new Http();
    await a.login("isoa@t.pf");
    const prod = (await a.json("/api/pharmacy/products", { body: { name: "Produit isolation", dci: "iso", dosage: "5 mg" } })).body.productId;
    await a.json("/api/pharmacy/stock/" + prod, { method: "PUT", body: { qty: 10, priceFcfa: 1000 } });

    // un client commande chez A avec une ordonnance attachée
    const client = new Http();
    await client.register("isoc@t.pf", "Client Iso");
    const presc = await client.json("/api/app/prescriptions", { body: { image: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" } });
    const ord = await client.json("/api/app/orders", { body: { pharmacyId: phA, prescriptionId: presc.body.prescriptionId, items: [{ productId: prod, qty: 1 }], deliveryMode: "pickup" } });
    expect(ord.status).toBe(201);

    // le pharmacien B : tout est 404 (ni fuite par la liste, ni par le détail, ni l'image)
    const b = new Http();
    await b.login("isob@t.pf");
    expect((await b.json("/api/pharmacy/orders/" + ord.body.orderId)).status).toBe(404);
    expect((await b.json("/api/pharmacy/orders/" + ord.body.orderId + "/prescription-image")).status).toBe(404);
    const list = await b.json("/api/pharmacy/orders");
    expect(list.body.orders.length).toBe(0);

    // le client B ne voit ni l'ordonnance ni la commande du client A
    const other = new Http();
    await other.register("isod@t.pf", "Client Iso D");
    expect((await other.json("/api/app/prescriptions/" + presc.body.prescriptionId + "/match")).status).toBe(404);
    expect((await other.json("/api/app/orders/" + ord.body.orderId)).status).toBe(404);
  });

  it("stock insuffisant : commande refusée, stock intact", async () => {
    const { env } = await import("cloudflare:test");
    const db = (env as any).DB;
    const admin = new Http();
    await admin.login("admin-IsoA@t.pf");
    const ph = await admin.json("/api/admin/pharmacies", { body: { name: "Pharma Stock", licenseNumber: "ML-STK-2", district: "Sogoniko" } });
    await admin.json("/api/admin/pharmacies/" + ph.body.pharmacyId + "/verify", { body: {} });
    const u = await db.prepare("SELECT id FROM users WHERE email = ?").bind("isoa@t.pf").first();
    await db.prepare("INSERT OR IGNORE INTO pharmacy_users (id, pharmacy_id, user_id) VALUES (?, ?, ?)")
      .bind(crypto.randomUUID(), ph.body.pharmacyId, u.id).run();
    const a = new Http();
    await a.login("isoa@t.pf");
    const prod = (await a.json("/api/pharmacy/products", { body: { name: "Produit rare", dci: "rare", dosage: "1 mg" } })).body.productId;
    await a.json("/api/pharmacy/stock/" + prod, { method: "PUT", body: { qty: 1, priceFcfa: 9999 } });

    const client = new Http();
    await client.register("clientd@t.pf", "Client D");
    const fail = await client.json("/api/app/orders", { body: { pharmacyId: ph.body.pharmacyId, items: [{ productId: prod, qty: 5 }], deliveryMode: "pickup" } });
    expect(fail.status).toBe(409);
    const still = await db.prepare("SELECT qty FROM pharmacy_stock WHERE product_id = ?").bind(prod).first();
    expect(still.qty).toBe(1);
  });

  it("déconnexion : la session est révoquée côté serveur", async () => {
    const http = new Http();
    await http.register("sess@t.pf", "Sess Test");
    expect((await http.json("/api/auth/me")).body.user).not.toBeNull();
    await http.logout();
    expect((await http.json("/api/auth/me")).body.user).toBeNull();
  });
});
