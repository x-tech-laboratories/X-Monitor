// Named API tokens declared in the config's tokens list, one bearer credential per client, each with a scope:
//
// - read: reads the API and /metrics, as the viewer role.
// - control: everything read allows plus the calls that act on a monitor, as the operator role.
// - push: the push routes, for every push monitor or only those listed under `monitors`; it signs nothing else in.
//
// The base app reads them through X-App's declared tokens, with the scopes src/app.ts gives; only a SHA-256 digest of
// each is kept. Tokens made on the account page work beside these.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { DeclaredToken } from "@x-tech-laboratories/x-app/server/declared_tokens";

// ── Scopes ───────────────────────────────────────────────────────────────────

export const SCOPES = ["read", "control", "push"] as const;
export type Scope = (typeof SCOPES)[number];

// The start of a minted token, so a secret scanner can recognise a leaked one.
export const TOKEN_PREFIX = "vgl_";

// ── Push ─────────────────────────────────────────────────────────────────────

// Whether this token may push heartbeats for this monitor.
export function covers_monitor(token: DeclaredToken, monitor_id: string): boolean {
  if (token.scope !== "push") return false;
  return token.limited_to === null || token.limited_to.includes(monitor_id);
}
