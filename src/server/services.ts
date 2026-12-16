// X-Monitor's work as the base app's server runs it: the engine built from the server's config file, its
// notifications and exporters, the "monitor" host table answered over it, and the engine's changes passed to every
// page as they happen.

// ── Imports ──────────────────────────────────────────────────────────────────

import { resolve } from "node:path";

import type { HostContext, HostServices, StartServices } from "@x-tech-laboratories/x-app/app/services";
import type { Viewer } from "@x-tech-laboratories/x-app/server/account_sign_in";
import { leading_cooldown } from "@x-tech-laboratories/x-app/server/events";
import { current_viewer } from "@x-tech-laboratories/x-app/server/viewer_scope";

import { XMonitorEngine } from "../core/coordination/engine.ts";
import { create_logger_for } from "../core/logging.ts";
import { CHANGES, type ChangeKind } from "../core/state/changes.ts";
import { api, monitor_calls, type MonitorCall } from "../shared/monitor_api.ts";
import type { ServerEngine } from "./engine_api.ts";
import { ExporterEngine } from "./exporters/index.ts";
import { ApiError, create_methods, type Caller, type Methods } from "./methods.ts";
import { NotificationEngine } from "./notifications/index.ts";

const log = create_logger_for("x_monitor.__main__");

// ── Callers ──────────────────────────────────────────────────────────────────

// The calls whose last argument is who asked, which the server fills in from the request.
const takes_caller = new Set<string>(["poll_monitor", "run_header_action", "run_action", "send_test_notification"]);

// Who made a request, for the audit trail: `token '<name>'` for one from the config, the owner or their token, or null.
export function acting_client(viewer: Viewer | null): string | null {
  if (viewer === null) return null;
  if (viewer.declared) return `token '${viewer.declared.name}'`;
  if (viewer.via === "token") return "the owner's token";
  return "the owner";
}

// The caller a viewer is: a signed-in browser is the page, whose own actions leave no audit line; the call in hand's
// viewer unless one is given, such as a REST route's request's.
export function caller_now(viewer: Viewer | null = current_viewer()): Caller {
  return { client: acting_client(viewer), from_page: viewer !== null && viewer.via !== "token" };
}

// ── Host table ───────────────────────────────────────────────────────────────

// Each call of the "monitor" table over the methods now running; every call but get_health waits for the saved
// state to load, and a call that takes its caller gets the request's.
export function monitor_table(methods: () => Methods, engine: () => ServerEngine): Record<MonitorCall, (...args: unknown[]) => Promise<unknown>> {
  const table = monitor_calls.map((name) => {
    const call = async (...args: unknown[]): Promise<unknown> => {
      if (name !== "get_health" && !engine().ready) throw new ApiError(503, { error: "X-Monitor is still loading its saved state; try again in a moment." });
      const given = takes_caller.has(name) ? [...Array.from({ length: api[name].params.length }, (_, index) => args[index]), caller_now()] : args;
      return (methods()[name] as (...given: unknown[]) => unknown)(...given);
    };
    return [name, call];
  });
  return Object.fromEntries(table) as Record<MonitorCall, (...args: unknown[]) => Promise<unknown>>;
}

// ── Changes ──────────────────────────────────────────────────────────────────

// The event every page hears the engine's changes by, with the kinds of change and the monitors they touched.
export const MONITOR_CHANGES_EVENT = "monitor_changes";

// Seconds a burst of changes waits before the pages are told again.
export const CHANGE_COOLDOWN_SECONDS = 0.5;

// Tells the pages what changed, at once for the first change and then at most once per cooldown.
export function follow_changes(emit: (event: string, data: unknown) => void): () => void {
  let kinds = new Set<ChangeKind>();
  let monitors = new Set<string>();
  const cooldown = leading_cooldown(CHANGE_COOLDOWN_SECONDS * 1000, () => {
    if (kinds.size === 0) return false;
    emit(MONITOR_CHANGES_EVENT, { kinds: [...kinds], monitors: [...monitors] });
    kinds = new Set();
    monitors = new Set();
    return true;
  });
  const unsubscribe = CHANGES.subscribe((kind, plugin_id) => {
    kinds.add(kind);
    if (plugin_id) monitors.add(plugin_id);
    cooldown.poke();
  });
  return () => {
    unsubscribe();
    cooldown.stop();
  };
}

// ── Services ─────────────────────────────────────────────────────────────────

// What X-Monitor's own routes reach through the base's services.
export interface MonitorOwn {
  engine: () => XMonitorEngine;
  methods: () => Methods;
  context: HostContext;
}

export interface MonitorServicesOptions {
  // An engine of another kind, such as the demo's, which applies sample readings instead of collecting.
  engine_class?: typeof XMonitorEngine;
  // Called after a restore has put a backup in place; the engine holds the file it restored, so X-Monitor restarts.
  after_restore?: () => void;
}

// Restarts the process, as systemd starts it again, so the engine opens the restored database afresh.
function restart_after_restore(): void {
  log.warn("Restarting to load the restored state database");
  setTimeout(() => process.exit(75), 500);
}

export function monitor_services(options: MonitorServicesOptions = {}): StartServices {
  const engine_class = options.engine_class ?? XMonitorEngine;
  return async (context) => {
    if (!context.config_file) throw new Error("X-Monitor runs only on a server with a config file.");
    const engine = new engine_class(context.config_file, {
      db_path_override: resolve(String(context.config.database)),
      handle_signals: true,
      notifications: (db, settings, agents) => new NotificationEngine(db, settings as Record<string, unknown>, agents as never) as never,
      exporters: (db, settings) => {
        const exporters = new ExporterEngine(db, settings as Record<string, unknown>);
        return { start: (monitors) => exporters.start(monitors as never), stop: () => exporters.stop() };
      },
      on_reload: (config) => context.reread_declared_tokens(config),
    });
    await engine.setup_modules();
    const server_engine = engine as unknown as ServerEngine;
    const methods = create_methods({ engine: server_engine, notifications: () => (engine.notifications instanceof NotificationEngine ? engine.notifications : null) });
    const stop_following = follow_changes(context.emit);
    // The saved state can take a while to load, so the server answers meanwhile and the calls wait for it.
    const running = engine.run().catch((error: unknown) => log.error(`The engine stopped: ${(error as Error).stack ?? String(error)}`));

    const own: MonitorOwn = { engine: () => engine, methods: () => methods, context };
    let stopped: Promise<void> | null = null;
    const stop = (): Promise<void> => (stopped ??= (async () => {
      stop_following();
      await running;
      await engine.shutdown();
    })());
    const services: HostServices = {
      tables: { monitor: { methods: monitor_table(() => methods, () => server_engine) } },
      own,
      // The engine writes through its own connection, so it flushes and closes before the file is replaced.
      before_restore: stop,
      after_restore: options.after_restore ?? restart_after_restore,
      stop,
    };
    return services;
  };
}
