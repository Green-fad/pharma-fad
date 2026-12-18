// ============================================================
// Pharma Fad — bindings et contexte applicatif
// ============================================================
import type { D1Database } from "@cloudflare/workers-types";
import type { Context } from "hono";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ENV: string;
  PLATFORM_NAME: string;
  DEFAULT_COMMISSION_RATE: string;
  DEFAULT_DELIVERY_FEE: string;
  AI_MOCK: string;
  // secrets (wrangler secret put) — absents en dev local : dégradations propres
  SESSION_SECRET?: string;
  PRESCRIPTION_KEY?: string;
  ZAI_API_KEY?: string;
  ZAI_API_BASE?: string;
  ZAI_MODEL?: string;
}

// Contexte partagé de tous les handlers/helpers (chemin générique : les
// helpers reçoivent le contexte de n'importe quelle route)
export type PfCtx = Context<{ Bindings: Env; Variables: Record<string, any> }, any>;

// Rôles de la plateforme (principe du moindre privilège)
export type Role = "customer" | "pharmacist" | "courier" | "platform_admin";

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  roles: Role[];
  pharmacies: string[]; // ids des pharmacies où l'utilisateur exerce
}

export type DBUser = {
  id: string; email: string; full_name: string; phone: string | null;
  password_hash: string; created_at: string; disabled: number;
};
export type DBRow = Record<string, any>;

export type PfEnv = { Bindings: Env; Variables: Record<string, any> };
