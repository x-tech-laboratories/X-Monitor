// X-Monitor as the base app runs it: its name, port and files, its roles and config tokens, and the calls its server
// answers over the engine, which are a host table, since they act on the machines it watches rather than on data
// every device keeps. Its server is the only copy of its data, so nothing syncs.

// ── Imports ──────────────────────────────────────────────────────────────────

import { define_app } from "@x-tech-laboratories/x-app/app/define";

import package_json from "../package.json" with { type: "json" };
import { api, ROLES, role_needed } from "./shared/monitor_api.ts";

// ── Tokens ───────────────────────────────────────────────────────────────────

// The scopes a token in the config's `tokens` list takes: read as a viewer, control as an operator, and push, which
// signs nothing in and only the push routes check, for every push monitor or those it lists under `monitors`.
export const token_scopes = {
  read: { role: "viewer", read_only: true },
  control: { role: "operator", read_only: false },
  push: { role: null, read_only: false, limitable: true },
};

// ── App ──────────────────────────────────────────────────────────────────────

export const app = define_app({
  id: "x-monitor",
  name: "X-Monitor",
  env_prefix: "X_MONITOR",
  version: package_json.version,
  summary: "X-Monitor: watches hosts and services and serves its dashboard.",
  instructions: "X-Monitor watches hosts and services. list_monitors and get_overview are the places to start; a monitor's id comes from them.",
  data_name: "monitoring history",
  database_file: "x-monitor.db",
  backup_prefix: "x-monitor",
  ports: { server: 8080, peer: 28081 },
  server_example: "https://monitor.example.org",
  features: [],
  roles: ROLES,
  sync: false,
  token_prefix: "xm",
  declared_tokens: { key: "tokens", scopes: token_scopes, limit_key: "monitors" },
  history_days: 0,
  host_tables: { monitor: { hosts: ["server"], network: "any", needs: role_needed, api } },
});
