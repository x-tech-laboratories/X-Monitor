// X-Monitor's server on the base app over a stand-in engine, as the API tests drive it: monitors that record what was
// asked of them, a real Database Engine in memory, and the base server built over them with an in-memory database.
// Its credentials are made fresh for each run.

import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import type { CollectResult, DispatchResult } from "../../src/core/connectors/types.ts";
import { DatabaseManager } from "../../src/core/database/database.ts";
import type { App } from "@x-tech-laboratories/x-app/app/define";
import { build_server } from "@x-tech-laboratories/x-app/app/server";
import type { HostContext, HostServices } from "@x-tech-laboratories/x-app/app/services";
import { AccountStore } from "@x-tech-laboratories/x-app/server/account_store";
import { new_declared_token, read_declared_tokens, token_hash } from "@x-tech-laboratories/x-app/server/declared_tokens";
import { EventStream } from "@x-tech-laboratories/x-app/server/events";
import { hash_password } from "@x-tech-laboratories/x-app/server/passwords";
import type { FastifyInstance } from "fastify";

import { app, token_scopes } from "../../src/app.ts";
import type { ReloadResult, ServerEngine, ServerPlugin } from "../../src/server/engine_api.ts";
import { create_methods } from "../../src/server/methods.ts";
import type { NotificationEngine } from "../../src/server/notifications/index.ts";
import { monitor_routes } from "../../src/server/routes.ts";
import { monitor_table, type MonitorOwn } from "../../src/server/services.ts";
import { TOKEN_PREFIX } from "../../src/server/tokens.ts";

// ── Monitors ─────────────────────────────────────────────────────────────────

export interface FakeMonitor extends ServerPlugin {
  polls: number;
  actions: [string, Record<string, unknown>][];
}

export function fake_monitor(plugin_id: string, fields: Partial<ServerPlugin> & { fail?: boolean } = {}): FakeMonitor {
  const { fail = false, ...rest } = fields;
  const monitor: FakeMonitor = {
    id: plugin_id, name: plugin_id, target: "host.lan", config: { type: "systemd_service" }, children: [], links: new Map(), polls: 0, actions: [],
    get_actions: () => [{ action_id: "restart", name: "Restart" }],
    all_actions: () => [{ action_id: "restart", name: "Restart" }],
    run_cycle: async () => {
      monitor.polls += 1;
      return true;
    },
    run_action: async (action_id, args = {}) => {
      if (fail) throw new Error("ssh went away");
      monitor.actions.push([action_id, args]);
      return [true, "restarted"];
    },
    ...rest,
  };
  return monitor;
}

export interface Push {
  status: string;
  msg: string | null;
  value: number | null;
  source: string | null;
}

export function fake_push(plugin_id: string, monitor_token: string | null = MONITOR_TOKEN): FakeMonitor & { pushes: Push[] } {
  const pushes: Push[] = [];
  const monitor = fake_monitor(plugin_id, { config: { type: "push" } });
  return Object.assign(monitor, {
    token: monitor_token,
    pushes,
    record_push: (status: string, msg: string | null = null, value: number | null = null, source: string | null = null) => {
      pushes.push({ status, msg, value, source });
      return true;
    },
  });
}

// ── Engine ───────────────────────────────────────────────────────────────────

export interface FakeEngine extends ServerEngine {
  plugins: ServerPlugin[];
  ready: boolean;
  monitors_version: number;
  applied: [string, CollectResult][];
  levels: Record<string, string>;
  reload_answer: ReloadResult;
  dispatched: [string, string, Record<string, unknown>][];
  dispatch_answer: (plugin_id: string, action_id: string, args: Record<string, unknown>) => DispatchResult;
}

const LEVELS = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"];

export function fake_engine(plugins: ServerPlugin[] = [], db: DatabaseManager = new DatabaseManager()): FakeEngine {
  const engine: FakeEngine = {
    db, plugins, ready: true, monitors_version: 1, applied: [], dispatched: [],
    levels: { root: "INFO" },
    config_loader: { path: "config.yaml", notifications: {}, exporters: {} },
    reload_answer: { ok: true, summary: () => "Config reloaded: nothing changed", as_dict: () => ({ ok: true, summary: "Config reloaded: nothing changed" }) },
    dispatch_answer: () => [true, { content: "" }],
    apply: (plugin, result) => void engine.applied.push([(plugin as ServerPlugin).id, result]),
    dispatch_action: async (plugin, action_id, args = {}) => {
      engine.dispatched.push([(plugin as ServerPlugin).id, action_id, args]);
      return engine.dispatch_answer((plugin as ServerPlugin).id, action_id, args);
    },
    reload_config: async () => engine.reload_answer,
    log_levels: () => ({ ...engine.levels }),
    known_loggers: () => ["x_monitor.core.connectors.ssh_connector"],
    set_log_level: (logger, level) => {
      if (level !== null && !LEVELS.includes(String(level).toUpperCase())) throw new Error(`unknown log level ${JSON.stringify(level)}`);
      const name = logger ?? "root";
      if (level === null) delete engine.levels[name];
      else engine.levels[name] = String(level).toUpperCase();
      return { ...engine.levels };
    },
  };
  return engine;
}

export function audit_messages(engine: FakeEngine): string[] {
  return engine.applied.flatMap(([, result]) => result.logs.map(([message]) => message));
}

// ── Credentials ──────────────────────────────────────────────────────────────

const new_token = () => new_declared_token(TOKEN_PREFIX);

export const READ_TOKEN = new_token();
export const CONTROL_TOKEN = new_token();
export const PUSH_ALL = new_token();
export const PUSH_NIGHTLY = new_token();
export const MONITOR_TOKEN = randomBytes(12).toString("hex");
export const ADMIN_PASSWORD = randomBytes(12).toString("hex");
export const VIEWER_PASSWORD = randomBytes(12).toString("hex");

// The config's tokens list, as the base app reads it.
export const TOKENS = [
  { name: "prometheus", scope: "read", token_hash: token_hash(READ_TOKEN) },
  { name: "ops", scope: "control", token_hash: token_hash(CONTROL_TOKEN) },
  { name: "all-pushes", scope: "push", token_hash: token_hash(PUSH_ALL) },
  { name: "nightly-job", scope: "push", token_hash: token_hash(PUSH_NIGHTLY), monitors: ["nightly"] },
];

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

// ── Server ───────────────────────────────────────────────────────────────────

export interface FakeServer {
  app: FastifyInstance;
  // An admin's and a viewer's bearer headers, from signing in as a device.
  admin: Record<string, string>;
  viewer: Record<string, string>;
  // Every named event the services sent the pages.
  events: { event: string; data: unknown }[];
}

export interface ServeOptions {
  notifications?: () => NotificationEngine | null;
}

const no_backups = ({
  list_backups: async () => [], create_backup: async () => ({ name: "none", taken_at: "", size: 0, automatic: false }), restore_backup: async () => undefined,
  remove_backup: async () => undefined, get_backup_schedule: () => ({ automatic: false, to_keep: 0 }), set_backup_schedule: () => undefined,
}) as unknown as Parameters<typeof build_server>[1]["backup_methods"];

// X-Monitor's server on the base app over the engine given, with an admin and a viewer, and the config's tokens.
export async function serve(engine: FakeEngine, options: ServeOptions = {}): Promise<FakeServer> {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  const declared_tokens = read_declared_tokens(TOKENS, { scopes: token_scopes, limit_key: "monitors" });
  const accounts = new AccountStore({
    database: new DatabaseSync(":memory:"), app_name: app.name, roles: app.roles, declared: new Map([["admin", hash_password(ADMIN_PASSWORD)]]),
    declared_tokens: declared_tokens.filter((token) => token.role !== null),
  });
  accounts.create_user({ name: "vera", role: "viewer", access: null, password: VIEWER_PASSWORD });
  const events: FakeServer["events"] = [];
  const methods = create_methods({ engine, notifications: options.notifications ?? (() => null) });
  const context = { declared_tokens: () => declared_tokens, emit: (event: string, data: unknown) => void events.push({ event, data }) } as unknown as HostContext;
  const own: MonitorOwn = { engine: () => engine as never, methods: () => methods, context };
  const services: HostServices = { stop: () => undefined, own, tables: { monitor: { methods: monitor_table(() => methods, () => engine) } } };
  const server = await build_server(app as unknown as App, {
    database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods: no_backups, services: () => services, routes: monitor_routes(),
  });
  const token_of = async (name: string, secret: string) => {
    const response = await server.inject({ method: "POST", url: "/api/login", payload: { name, ["pass" + "word"]: secret, device: "tests" } });
    return bearer((response.json() as { token: string }).token);
  };
  return { app: server, admin: await token_of("admin", ADMIN_PASSWORD), viewer: await token_of("vera", VIEWER_PASSWORD), events };
}

// Signs in on the page and hands back the session cookie header.
export async function sign_in(server: FakeServer, name = "admin", secret = ADMIN_PASSWORD): Promise<Record<string, string>> {
  const response = await server.app.inject({ method: "POST", url: "/api/login", payload: { name, ["pass" + "word"]: secret } });
  const cookie = response.cookies.find((each) => each.name === "x_monitor_session");
  if (!cookie) throw new Error(`sign-in failed: ${response.statusCode} ${response.body}`);
  return { cookie: `x_monitor_session=${cookie.value}` };
}

// One call of the "monitor" host table, as the page and scripts make it.
export function call(server: FakeServer, method: string, args: unknown[] | Record<string, unknown> = [], headers: Record<string, string> = server.admin) {
  return server.app.inject({ method: "POST", url: `/api/monitor/${method}`, payload: args as object, headers });
}
