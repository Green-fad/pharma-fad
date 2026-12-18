// ============================================================
// Authentification et permissions
// — sessions : token aléatoire 32 octets, stocké haché (SHA-256),
//   cookie HttpOnly SameSite=Lax, TTL 30 jours, révocation serveur.
// — rôles en base (user_roles) + appartenance pharmacie (pharmacy_users).
// ============================================================
import { Context, Next } from "hono";
import type { PfCtx, Role, SessionUser } from "../types";
import { sha256Hex, randomToken, uuid } from "./crypto";

const COOKIE = "pf_session";
const TTL_DAYS = 30;

export function sessionCookieHeader(token: string, maxAgeSec = TTL_DAYS * 86400, secure = true): string {
  const securePart = secure ? " Secure;" : "";
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax;${securePart} Max-Age=${maxAgeSec}`;
}

export function clearCookieHeader(): string {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function getCookie(c: Context): string | null {
  const raw = c.req.header("cookie") || "";
  const m = raw.split(";").map((s) => s.trim()).find((s) => s.startsWith(COOKIE + "="));
  return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : null;
}

/** Crée une session serveur et pose le cookie (Secure uniquement en HTTPS :
 *  sur http://localhost les clients exigeants refusent les cookies Secure). */
export async function createSession(c: PfCtx, userId: string): Promise<void> {
  const token = randomToken(32);
  const expires = new Date(Date.now() + TTL_DAYS * 86400_000).toISOString().replace("T", " ").slice(0, 19);
  await c.env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(uuid(), userId, await sha256Hex(token), expires)
    .run();
  const isHttps = (c.req.url || "").startsWith("https://") || (c.req.header("x-forwarded-proto") || "") === "https";
  c.header("Set-Cookie", sessionCookieHeader(token, TTL_DAYS * 86400, isHttps));
}

/** Révoque la session courante (logout). */
export async function revokeSession(c: PfCtx): Promise<void> {
  const token = getCookie(c);
  if (token) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .run();
  }
  c.header("Set-Cookie", clearCookieHeader());
}

/** Charge l'utilisateur de la session courante dans c.set("user") — ou null. */
export async function loadUser(c: PfCtx): Promise<SessionUser | null> {
  const token = getCookie(c);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.full_name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.disabled = 0`
  )
    .bind(await sha256Hex(token))
    .first<{ id: string; email: string; full_name: string }>();
  if (!row) return null;
  const roles = (
    await c.env.DB.prepare("SELECT role FROM user_roles WHERE user_id = ?").bind(row.id).all()
  ).results.map((r: any) => r.role as Role);
  const pharmacies = (
    await c.env.DB.prepare("SELECT pharmacy_id FROM pharmacy_users WHERE user_id = ?").bind(row.id).all()
  ).results.map((r: any) => r.pharmacy_id as string);
  return { id: row.id, email: row.email, fullName: row.full_name, roles, pharmacies };
}

/** Middleware : exige au moins un des rôles — 401 sans session, 403 sinon. */
export function requireRole(...roles: Role[]) {
  return async (c: PfCtx, next: Next) => {
    const user: SessionUser | undefined = c.get("user");
    if (!user) return c.json({ error: "Authentification requise" }, 401);
    if (roles.length && !roles.some((r) => user.roles.includes(r)))
      return c.json({ error: "Accès refusé pour ce rôle" }, 403);
    await next();
  };
}

/** Middleware de session : charge l'utilisateur si présent (sans bloquer). */
export async function sessionMiddleware(c: PfCtx, next: Next) {
  const user = await loadUser(c);
  c.set("user", user as any);
  await next();
}
