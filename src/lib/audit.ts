// ============================================================
// Traçabilité — journal d'audit (accès sensibles) + événements
// métier (statuts commandes/livraisons) + notifications.
// ============================================================
import { Context } from "hono";
import type { PfCtx } from "../types";
import { uuid } from "./crypto";

// type défini dans types.ts

export async function audit(
  c: PfCtx,
  action: string,
  entity?: string,
  entityId?: string,
  meta?: unknown
): Promise<void> {
  const user = c.get("user");
  const ip = c.req.header("cf-connecting-ip") || null;
  await c.env.DB.prepare(
    "INSERT INTO audit_logs (id, actor_user_id, action, entity, entity_id, meta, ip) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(uuid(), user?.id ?? null, action, entity ?? null, entityId ?? null, meta ? JSON.stringify(meta).slice(0, 2000) : null, ip)
    .run();
}

/** Événement métier, visible dans la timeline d'une commande / livraison. */
export async function event(
  c: PfCtx,
  entity: string,
  entityId: string,
  action: string,
  detail?: string
): Promise<void> {
  const user: any = c.get("user");
  await c.env.DB.prepare(
    "INSERT INTO events (id, entity, entity_id, actor_user_id, action, detail) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(uuid(), entity, entityId, user?.id ?? null, action, detail ?? null)
    .run();
}

export async function notify(
  c: PfCtx,
  userId: string,
  title: string,
  body: string
): Promise<void> {
  await c.env.DB.prepare("INSERT INTO notifications (id, user_id, title, body) VALUES (?, ?, ?, ?)")
    .bind(uuid(), userId, title, body)
    .run();
}
