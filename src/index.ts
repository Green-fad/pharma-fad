// ============================================================
// Pharma Fad — point d'entrée (Green Fad, Mali)
// API Hono + assets statiques (4 espaces : app, pharmacy, courier, admin)
// ============================================================
import { Hono } from "hono";
import type { Env, PfEnv, SessionUser } from "./types";
import { sessionMiddleware } from "./lib/auth";
import { auth } from "./routes/auth";
import { appRoutes } from "./routes/app";
import { pharmacyRoutes } from "./routes/pharmacy";
import { courierRoutes } from "./routes/courier";
import { adminRoutes } from "./routes/admin";

declare module "hono" {
  interface ContextRenderer {}
}

// (PfEnv défini dans types.ts)
export interface AppVars {
  user: SessionUser | null;
}

const api = new Hono<PfEnv>();

api.get("/health", (c) => c.json({ ok: true, service: "pharma-fad", env: c.env.ENV, time: new Date().toISOString() }));

api.route("/auth", auth);
api.route("/app", appRoutes);
api.route("/pharmacy", pharmacyRoutes);
api.route("/courier", courierRoutes);
api.route("/admin", adminRoutes);

// catalogue public (lisible par tous : transparence des prix)
api.get("/catalog/products", async (c) => {
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const sql = q
    ? `SELECT p.id, p.name, p.dci, p.dosage, p.form, p.category FROM products p
       WHERE lower(p.name) LIKE ?1 OR lower(p.dci) LIKE ?1 OR lower(p.keywords) LIKE ?1 LIMIT 30`
    : "SELECT p.id, p.name, p.dci, p.dosage, p.form, p.category FROM products p LIMIT 30";
  const rows = (await c.env.DB.prepare(sql).bind("%" + q + "%").all()).results;
  return c.json({ products: rows });
});

// erreurs API uniformes (jamais de stack trace brute au client)
api.onError((err, c) => {
  console.error("API error:", err?.message, err?.stack?.slice(0, 300));
  return c.json({ error: "Erreur interne : réessayez. Si le problème persiste, contactez le support Pharma Fad." }, 500);
});

const app = new Hono<PfEnv>();

app.use("/api/*", sessionMiddleware);
app.route("/api", api);

// pages statiques (assets binding) — les autres chemins tombent sur les espaces
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
