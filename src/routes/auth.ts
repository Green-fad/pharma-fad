// ============================================================
// /api/auth — comptes, sessions, rôles
// ============================================================
import { Hono } from "hono";
import type { PfEnv, Role, DBUser } from "../types";
import { hashPassword, verifyPassword, uuid } from "../lib/crypto";
import { createSession, revokeSession, requireRole, sessionMiddleware } from "../lib/auth";
import { audit } from "../lib/audit";



export const auth = new Hono<PfEnv>();

auth.use("*", sessionMiddleware);

function publicUser(u: DBUser, roles: Role[], pharmacies: string[]) {
  return { id: u.id, email: u.email, fullName: u.full_name, phone: u.phone, roles, pharmacies };
}

auth.post("/register", async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const email = String(b.email || "").trim().toLowerCase();
  const fullName = String(b.fullName || "").trim();
  const password = String(b.password || "");
  const phone = String(b.phone || "").trim() || null;
  if (!email.includes("@") || fullName.length < 2 || password.length < 8)
    return c.json({ error: "E-mail valide, nom et mot de passe (8 caractères minimum) requis" }, 400);
  const exists = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (exists) return c.json({ error: "Un compte existe déjà avec cet e-mail" }, 409);
  const id = uuid();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO users (id, email, full_name, phone, password_hash) VALUES (?, ?, ?, ?, ?)").bind(id, email, fullName, phone, await hashPassword(password)),
    c.env.DB.prepare("INSERT INTO user_roles (id, user_id, role) VALUES (?, ?, 'customer')").bind(uuid(), id),
  ]);
  await audit(c, "user.register", "user", id, { email });
  await createSession(c, id);
  const u = (await c.env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first()) as DBUser;
  return c.json({ user: publicUser(u, ["customer"], []) }, 201);
});

auth.post("/login", async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const email = String(b.email || "").trim().toLowerCase();
  const password = String(b.password || "");
  const u = (await c.env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first()) as DBUser | null;
  // même message pour compte inconnu / mot de passe faux (pas d'énumération)
  const ok = u && !u.disabled && (await verifyPassword(password, u.password_hash));
  if (!ok) return c.json({ error: "E-mail ou mot de passe incorrect" }, 401);
  await createSession(c, u!.id);
  const roles = (await c.env.DB.prepare("SELECT role FROM user_roles WHERE user_id = ?").bind(u!.id).all()).results.map((r: any) => r.role);
  const pharmacies = (await c.env.DB.prepare("SELECT pharmacy_id FROM pharmacy_users WHERE user_id = ?").bind(u!.id).all()).results.map((r: any) => r.pharmacy_id);
  await audit(c, "user.login", "user", u!.id);
  return c.json({ user: publicUser(u!, roles, pharmacies) });
});

auth.post("/logout", async (c) => {
  await revokeSession(c);
  return c.json({ ok: true });
});

auth.get("/me", async (c) => {
  const user: any = c.get("user");
  if (!user) return c.json({ user: null }, 200);
  return c.json({ user });
});

// Le rattachement professionnel (pharmacien, livreur) est géré par la
// plateforme : l'inscription publique crée toujours un compte client.
auth.post("/role-request", requireRole("customer"), async (c) => {
  const b = await c.req.json().catch(() => ({})) as any;
  const requested = String(b.role || "");
  if (!["pharmacist", "courier"].includes(requested))
    return c.json({ error: "Rôle demandé non traité par ce canal" }, 400);
  await audit(c, "user.role_request", "user", (c.get("user") as any).id, { requested });
  return c.json({ ok: true, note: "Demande enregistrée : l'administration Green Fad rattache les professionnels après vérification des justificatifs." }, 202);
});
