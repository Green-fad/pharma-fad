// Client HTTP de test : conserve le cookie de session entre les requêtes
import { SELF } from "cloudflare:test";

export class Http {
  cookie = "";
  last: Response | null = null;

  async req(path: string, opts: any = {}) {
    const res = await SELF.fetch("https://pharma-fad.test" + path, {
      method: opts.method || (opts.body ? "POST" : "GET"),
      headers: {
        ...(opts.body ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(opts.headers || {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    this.last = res;
    return res;
  }

  async json(path: string, opts: any = {}) {
    const res = await this.req(path, opts);
    let body: any = {};
    try { body = await res.json(); } catch { /* pas de corps JSON */ }
    return { status: res.status, body };
  }

  async login(email: string, password = "MotDePasse123!") {
    return this.json("/api/auth/login", { body: { email, password } });
  }

  async register(email: string, fullName: string, password = "MotDePasse123!") {
    // un compte crée par CE client : la session du nouveau compte remplace la sienne
    return this.json("/api/auth/register", { body: { email, fullName, password } });
  }

  /** Inscription d'un TIERS faite par un compte déjà connecté (admin, etc.) :
   *  la session de l'appelant est préservée. */
  async registerFor(email: string, fullName: string, password = "MotDePasse123!") {
    const res = await SELF.fetch("https://pharma-fad.test/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: JSON.stringify({ email, fullName, password }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  async logout() {
    return this.json("/api/auth/logout", { method: "POST" });
  }
}

export function b64(o: unknown): string {
  return btoa(typeof o === "string" ? o : JSON.stringify(o));
}
