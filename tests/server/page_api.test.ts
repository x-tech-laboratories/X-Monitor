import { afterEach, describe, expect, it, vi } from "vitest";

import { DatabaseManager } from "../../src/core/database/database.ts";
import { CHANGES } from "../../src/core/state/changes.ts";
import { CronSchedule } from "../../src/core/coordination/schedule.ts";
import { NotificationEngine } from "../../src/server/notifications/index.ts";
import { follow_changes, MONITOR_CHANGES_EVENT } from "../../src/server/services.ts";
import { make_plugin } from "../harness.ts";
import { apply, SpecPlugin } from "../views/helpers.ts";
import { CONTROL_TOKEN, READ_TOKEN, bearer, call, fake_engine, fake_monitor, serve, sign_in, type FakeServer } from "./fake_server.ts";

let server: FakeServer | null = null;

afterEach(async () => {
  await server?.app.close();
  server = null;
});

// ── Old addresses ────────────────────────────────────────────────────────────

describe("the Python dashboard's addresses", () => {
  it("lead a monitor's old address to its page", async () => {
    server = await serve(fake_engine([fake_monitor("Local Services")], new DatabaseManager()));
    const reply = await server.app.inject({ url: "/monitor/Local%20Services" });
    expect(reply.statusCode).toBe(302);
    expect(reply.headers.location).toBe("/#/monitor/Local%20Services");
  });

  // X-App refuses a path that escapes a slash, so the sign-in guard and the router never read it differently.
  it("refuses an old address whose id escapes a slash, as every X-App server does", async () => {
    server = await serve(fake_engine([fake_monitor("nas/zfs")], new DatabaseManager()));
    expect((await server.app.inject({ url: "/monitor/nas%2Fzfs" })).statusCode).toBe(400);
  });

  it("lead the events, schedules and logs pages to theirs", async () => {
    server = await serve(fake_engine([], new DatabaseManager()));
    for (const section of ["events", "schedules", "logs"]) {
      expect((await server.app.inject({ url: `/${section}` })).headers.location).toBe(`/#/${section}`);
    }
  });
});

// ── The shell and the overview ───────────────────────────────────────────────

describe("the sidebar", () => {
  it("shows the tree with statuses, keyed by path, and the kept sidebar settings", async () => {
    const db = new DatabaseManager();
    db.insert_status("nas", "failed");
    db.set_setting("tree_expanded", "[\"host\"]");
    db.set_setting("drawer_width", "300");
    const nas = fake_monitor("nas");
    const host = fake_monitor("host", { name: "Host", children: [nas], restates_children: true });
    const storage = fake_monitor("storage", { name: "Storage", children: [nas], restates_children: true, links: new Map([["nas", "On host"]]) });
    server = await serve(fake_engine([host, storage], db));
    const body = (await call(server, "get_sidebar", [], server.viewer)).json();
    expect(body.nodes).toEqual([
      { id: "host", monitor: "host", label: "Host", state: "unavailable", children: [{ id: "host/nas", monitor: "nas", label: "nas", state: "failed" }] },
      { id: "storage", monitor: "storage", label: "Storage", state: "unavailable", children: [{ id: "storage/nas", monitor: "nas", label: "On host", state: "failed" }] },
    ]);
    expect(body.settings).toEqual({ drawer_width: 300, expanded: ["host"], accordion: false });
  });

  it("keeps only the page's own settings, which a viewer may change", async () => {
    const engine = fake_engine([]);
    server = await serve(engine);
    expect((await call(server, "set_ui_setting", ["tree_accordion", "1"], server.viewer)).statusCode).toBeLessThan(300);
    expect(engine.db.get_setting("tree_accordion")).toBe("1");
    expect((await call(server, "set_ui_setting", ["group_expanded_web", "{}"], server.viewer)).statusCode).toBeLessThan(300);
    expect((await call(server, "set_ui_setting", ["notifications.muted:web", "1"])).statusCode).toBe(400);
  });
});

describe("the overview", () => {
  it("tallies the monitors and builds the fleet sections", async () => {
    const db = new DatabaseManager();
    db.insert_status("web", "online");
    db.insert_status("backup", "failed");
    for (const value of [1, 0, 1]) db.insert_metric("host.lan", "web", "probe_ok", value);
    db.insert_metric("host.lan", "deploy", "generation", 42);
    db.insert_metric("host.lan", "deploy", "up_to_date", 0);
    db.insert_metric("host.lan", "scan", "vulnerable", 2);
    db.insert_metric("host.lan", "scan", "open_ports", 5);
    const leaves = [
      fake_monitor("web", { config: { type: "http" } }),
      fake_monitor("backup", { name: "Repo", config: { type: "smart" } }),
      fake_monitor("deploy", { name: "Deploy", config: { type: "nixos_upgrade" } }),
      fake_monitor("scan", { name: "Scan", config: { type: "vuln_scan" } }),
    ];
    const host = fake_monitor("host", { name: "Host", children: leaves, restates_children: true, config: { type: "group" } });
    server = await serve(fake_engine([host], db));
    const body = (await call(server, "get_overview")).json();
    expect(body.monitors.map((row: { id: string }) => row.id)).toEqual(["web", "backup", "deploy", "scan"]);
    expect(body.status_counts).toMatchObject({ online: 1, failed: 1, unavailable: 2 });
    expect(body.type_tiles[0]).toMatchObject({ value: 1 });
    const fleet = body.fleet;
    expect(fleet.hosts[0]).toMatchObject({ id: "host", state: "failed", caption: "4 monitors · 1 failed" });
    expect(fleet.reachability[0]).toMatchObject({ id: "web", host: "Host", metric: "probe_ok", share_text: "66.7% up" });
    // No X-Backups monitor, so no backups section.
    expect(fleet.backups).toBeNull();
    expect(fleet.deploys[0]).toMatchObject({ caption: "gen 42 · drift" });
    expect(fleet.findings[0]).toMatchObject({ vulnerable: 2, text: "2 · 0 · 0 · 5 open ports" });
    expect(body.recent_metrics.length).toBeGreaterThan(0);
  });
});

describe("the schedules", () => {
  it("lists scheduled actions soonest first with their last run, and triggered ones last", async () => {
    const db = new DatabaseManager();
    const entry = { action: "run_backup", cron: CronSchedule.parse("0 3 * * *"), args: {}, result_key: (id: string) => `schedule-result:${id}:run_backup:0 3 * * *` };
    db.set_setting(entry.result_key("nas"), JSON.stringify({ at: 1790000000, ok: false, message: "repository locked" }));
    const trigger = { action: "restart", args: { unit: "x" }, describe: () => "when status is failed", result_key: () => "trigger-result:none" };
    const nas = fake_monitor("nas", { name: "Nas", scheduled_actions: [entry], all_actions: () => [{ action_id: "run_backup", name: "Back up now" }] });
    const web = fake_monitor("web", { name: "Web", triggered_actions: [trigger] });
    server = await serve(fake_engine([fake_monitor("host", { name: "Host", children: [nas] }), web], db));
    const rows = (await call(server, "list_schedules")).json();
    expect(rows[0]).toMatchObject({ id: "nas:0", monitor: "Host › Nas", action: "Back up now", cron: "0 3 * * *", outcome: "Failed", message: "repository locked" });
    expect(rows[0].next).toMatch(/^\w{3} \d{2} \w{3} 03:00$/);
    expect(rows[1]).toMatchObject({ id: "web:trigger:0", action: "Restart (unit: x)", cron: "When status is failed", next: "on that event", last: "not yet", outcome: "" });
  });
});

// ── A monitor's page ─────────────────────────────────────────────────────────

describe("a monitor's page", () => {
  it("carries the header, actions, notification state, dialogs and the widgets with their readings", async () => {
    const db = new DatabaseManager();
    const plugin = make_plugin(SpecPlugin, {
      name: "web", id: "web",
      ui_spec: {
        layout: [["load"], ["events"]],
        cards: { load: { title: "Load", metric: "load", format: "decimal1", color: { warning: 1, threshold: 2 } } },
        events: true,
        dialogs: { preview: { kind: "read", title: "Preview of {plugin.name}", action_id: "preview" } },
      },
    }, db);
    apply(plugin, { metrics: { load: 1.5 }, status: "warning" });
    const notifications = new NotificationEngine(db, {}, null);
    notifications.channels = new Map([["desk", { id: "desk", type: "desktop", send: async () => {} }]]);
    notifications.start([plugin as never]);
    server = await serve(fake_engine([plugin as never], db), { notifications: () => notifications });
    const page = (await call(server, "get_monitor_page", ["web"])).json();
    expect(page).toMatchObject({ id: "web", name: "web", mute: { present: true, sending: true }, dialogs: { web: { preview: { title: "Preview of web" } } } });
    expect(page.body.rows[0].cells[0].content[0]).toEqual({ type: "value", title: "Load", text: "1.5", state: "warning" });

    expect((await call(server, "set_muted", { monitor_id: "web", muted: true })).json()).toEqual({ muted: true, muted_by: "web", message: "web muted" });
    expect((await call(server, "get_monitor_page", ["web"])).json().mute.sending).toBe(false);
    expect((await call(server, "get_notifications")).json()).toEqual({ channels: [{ id: "desk", type: "desktop" }], windows: [], muted: [{ id: "web", name: "web" }] });
    expect((await call(server, "set_muted", { monitor_id: "web", muted: false }, server.viewer)).statusCode).toBe(403);
    notifications.stop();
  });

  it("runs any action with its arguments, auditing only callers other than the page", async () => {
    const plugin = fake_monitor("web");
    const engine = fake_engine([plugin]);
    server = await serve(engine);
    const ran = await call(server, "run_action", { monitor_id: "web", action_id: "save", args: { content: "x" }, label: "Save" }, await sign_in(server));
    expect(ran.json()).toEqual({ success: true, content: "restarted", notice: "restarted", tone: "positive", job_id: null });
    expect(plugin.actions).toEqual([["save", { content: "x" }]]);
    expect(engine.applied).toEqual([]);
    await call(server, "run_action", ["web", "save"], bearer(CONTROL_TOKEN));
    expect(engine.applied).toHaveLength(1);
  });

  it("is 404 for an unknown monitor", async () => {
    server = await serve(fake_engine([]));
    expect((await call(server, "get_monitor_page", ["nope"])).statusCode).toBe(404);
  });

  it("shows the starting page while the engine loads its saved state", async () => {
    const engine = fake_engine([fake_monitor("web")]);
    server = await serve(engine);
    engine.ready = false;
    const api = await call(server, "get_monitor_page", ["web"]);
    expect([api.statusCode, api.json()]).toEqual([503, { status: "starting" }]);
    const page = await server.app.inject({ url: "/" });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain("X-Monitor is starting");
  });
});

describe("the logs search", () => {
  it("searches every chosen journal at once, a failing one saying why", async () => {
    const engine = fake_engine([fake_monitor("a", { config: { type: "journal" }, max_entries: 200 }), fake_monitor("b", { config: { type: "journal" } })]);
    engine.dispatch_answer = (plugin_id) => (plugin_id === "a" ? [true, { entries: JSON.stringify([{ epoch: 1, message: "hi" }]) }] : [false, { content: "journalctl failed" }]);
    server = await serve(engine);
    expect((await call(server, "list_journal_monitors", [], server.viewer)).json()).toEqual({ monitors: [{ id: "a", target: "host.lan" }, { id: "b", target: "host.lan" }], default_limit: 500 });
    const found = (await call(server, "search_logs", { monitor_ids: ["a", "b"], since: "6h", priority: 4 }, server.viewer)).json();
    expect(found.summary).toBe("1 entry from 1 host. Not searched: host.lan (journalctl failed)");
    expect(found.rows.map((row: { message: string }) => row.message)).toEqual(["hi"]);
    expect((await call(server, "search_logs", { monitor_ids: ["a"], since: "1y" })).statusCode).toBe(400);
    expect(engine.dispatched[0]).toEqual(["a", "query_logs", { since: "6h", priority: 4, unit: "", text: "", limit: 500 }]);
  });
});

// ── Calls by name, OpenAPI and MCP ───────────────────────────────────────────

describe("the monitor calls", () => {
  it("take their arguments in order or by name, and leave push to its own routes", async () => {
    server = await serve(fake_engine([fake_monitor("web")]));
    expect((await call(server, "get_monitor", ["web"])).json().id).toBe("web");
    expect((await call(server, "get_monitor", { monitor_id: "web" })).json().id).toBe("web");
    expect((await call(server, "poll_monitor", ["web"])).json()).toEqual({ polled: true });
    expect((await call(server, "push", [])).statusCode).toBe(404);
  });

  it("are described in the OpenAPI document under the monitor table's paths", async () => {
    server = await serve(fake_engine([]));
    const document = (await server.app.inject({ url: "/api/openapi.json", headers: bearer(READ_TOKEN) })).json();
    expect(Object.keys(document.paths)).toContain("/api/monitor/get_summary");
    expect(Object.keys(document.paths)).toContain("/api/monitor/run_action");
  });

  it("are reached through MCP's search and run tools, which a read token may call when they only read", async () => {
    server = await serve(fake_engine([fake_monitor("web")]));
    const rpc = async (method: string, params: unknown, token: string) => {
      const reply = await server!.app.inject({
        method: "POST", url: "/api/mcp", payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        headers: { ...bearer(token), "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      });
      const data = reply.headers["content-type"]?.includes("text/event-stream") ? /^data: (.+)$/m.exec(reply.body)![1]! : reply.body;
      return JSON.parse(data) as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } };
    };
    const tools = (await rpc("tools/list", {}, READ_TOKEN)).result!.tools!.map((tool) => tool.name);
    expect(tools.sort()).toEqual(["run_read_tool", "run_tool", "search_tools"]);
    const summary = await rpc("tools/call", { name: "run_read_tool", arguments: { name: "get_summary", arguments: {} } }, READ_TOKEN);
    expect(JSON.parse(summary.result!.content![0]!.text).total).toBe(1);
    const poll = await rpc("tools/call", { name: "run_tool", arguments: { name: "poll_monitor", arguments: { monitor_id: "web" } } }, CONTROL_TOKEN);
    expect(JSON.parse(poll.result!.content![0]!.text)).toEqual({ polled: true });
    expect((await rpc("tools/call", { name: "run_tool", arguments: { name: "poll_monitor", arguments: { monitor_id: "web" } } }, READ_TOKEN)).result!.isError).toBe(true);
  });
});

// ── Changes and backups ──────────────────────────────────────────────────────

describe("the engine's changes", () => {
  it("tell the pages which kinds and monitors changed, a burst at most once per cooldown", () => {
    vi.useFakeTimers();
    const sent: [string, unknown][] = [];
    const stop = follow_changes((event, data) => void sent.push([event, data]));
    CHANGES.publish("status", "web");
    CHANGES.publish("metric", "db");
    vi.advanceTimersByTime(600);
    expect(sent).toEqual([
      [MONITOR_CHANGES_EVENT, { kinds: ["status"], monitors: ["web"] }],
      [MONITOR_CHANGES_EVENT, { kinds: ["metric"], monitors: ["db"] }],
    ]);
    stop();
    vi.useRealTimers();
  });
});

describe("the state database's backups", () => {
  it("are an admin's alone", async () => {
    server = await serve(fake_engine([]));
    expect((await server.app.inject({ method: "POST", url: "/api/backups/list_backups", payload: [], headers: server.admin })).statusCode).toBe(200);
    expect((await server.app.inject({ method: "POST", url: "/api/backups/list_backups", payload: [], headers: server.viewer })).statusCode).toBe(403);
  });
});
