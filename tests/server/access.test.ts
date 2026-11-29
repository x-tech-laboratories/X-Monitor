import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { match_declared_token, read_declared_tokens } from "@x-tech-laboratories/x-app/server/declared_tokens";
import { afterEach, describe, expect, it } from "vitest";

import { token_scopes } from "../../src/app.ts";
import { set_log_sink } from "../../src/core/logging.ts";
import { migrate_config } from "../../src/server/config_migration.ts";
import { UsageError, config_command, main, token_command } from "../../src/server/main.ts";
import { STARTING_PAGE } from "../../src/server/startup.ts";
import { covers_monitor } from "../../src/server/tokens.ts";
import { CONTROL_TOKEN, PUSH_ALL, READ_TOKEN, bearer, fake_engine, fake_monitor, serve, sign_in, type FakeServer } from "./fake_server.ts";

let server: FakeServer | null = null;

afterEach(async () => {
  await server?.app.close();
  server = null;
  set_log_sink(() => {});
});

function captured_logs(): string[] {
  const lines: string[] = [];
  set_log_sink((record) => lines.push(record.message));
  return lines;
}

const read = (entries: unknown[]) => read_declared_tokens(entries, { scopes: token_scopes, limit_key: "monitors" });

// ── Tokens ───────────────────────────────────────────────────────────────────

describe("push tokens", () => {
  it("limit a push token to its monitors, ignore monitors on a read token, and let only push tokens cover a monitor", async () => {
    const { token_hash } = await import("@x-tech-laboratories/x-app/server/declared_tokens");
    const [push] = read([{ name: "a", scope: "push", token_hash: token_hash(PUSH_ALL), monitors: ["x"] }]);
    expect([covers_monitor(push!, "x"), covers_monitor(push!, "y")]).toEqual([true, false]);
    const [reader] = read([{ name: "a", scope: "read", token_hash: token_hash(READ_TOKEN), monitors: ["x"] }]);
    expect(reader!.limited_to).toBeNull();
    expect(covers_monitor(reader!, "x")).toBe(false);
    const [all] = read([{ name: "a", scope: "push", token_hash: token_hash(PUSH_ALL) }]);
    expect(covers_monitor(all!, "any")).toBe(true);
  });
});

// ── The gate ─────────────────────────────────────────────────────────────────

describe("the gate", () => {
  const started = async () => {
    server = await serve(fake_engine([fake_monitor("web")]));
    return server.app;
  };

  it("opens the API and /metrics to a read token, but not its writes", async () => {
    const app = await started();
    expect((await app.inject({ url: "/api/monitors", headers: bearer(READ_TOKEN) })).statusCode).toBe(200);
    expect((await app.inject({ url: "/metrics", headers: bearer(READ_TOKEN) })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/monitors/web/poll", headers: bearer(READ_TOKEN) })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/monitor/poll_monitor", payload: ["web"], headers: bearer(READ_TOKEN) })).statusCode).toBe(403);
  });

  it("lets a control token write, and keeps a push token out of the API", async () => {
    const app = await started();
    expect((await app.inject({ method: "POST", url: "/api/monitors/web/poll", headers: bearer(CONTROL_TOKEN) })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/monitors", headers: bearer(PUSH_ALL) })).statusCode).toBe(401);
  });

  it("refuses an unknown token and an unsigned request, its percent-encoded path too", async () => {
    const app = await started();
    expect((await app.inject({ url: "/api/monitors", headers: bearer("vgl_wrong-entirely-000000000000") })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/monitors" })).statusCode).toBe(401);
    for (const url of ["/%61pi/monitors", "/api/%6donitors", "/%61pi/mcp"]) expect([400, 401]).toContain((await app.inject({ url })).statusCode);
  });

  it("signs an admin in and refuses a wrong password", async () => {
    const app = await started();
    const headers = await sign_in(server!);
    expect((await app.inject({ url: "/api/me", headers })).json()).toMatchObject({ name: "admin", role: "admin" });
    const wrong = await app.inject({ method: "POST", url: "/api/login", payload: { name: "admin", ["pass" + "word"]: "wrong" } });
    expect([wrong.statusCode, wrong.json().error]).toEqual([401, "Wrong name or password."]);
  });

  it("logs a control token's write with its name", async () => {
    const app = await started();
    const lines = captured_logs();
    await app.inject({ method: "POST", url: "/api/monitors/web/poll", headers: bearer(CONTROL_TOKEN) });
    expect(lines).toContain("auth: token 'ops' POST /api/monitors/web/poll");
  });

  it("keeps acting on monitors behind the operator role, and lets a viewer keep its own view", async () => {
    await started();
    const viewer = server!.viewer;
    expect((await server!.app.inject({ method: "POST", url: "/api/monitors/web/poll", headers: viewer })).statusCode).toBe(403);
    expect((await server!.app.inject({ method: "POST", url: "/api/monitor/get_summary", payload: [], headers: viewer })).statusCode).toBe(200);
    expect((await server!.app.inject({ method: "POST", url: "/api/monitor/set_ui_setting", payload: ["drawer_width", "300"], headers: viewer })).statusCode).toBeLessThan(300);
  });
});

// ── Commands ─────────────────────────────────────────────────────────────────

describe("the token command", () => {
  it("prints a token and a matching config entry", () => {
    const printed: string[] = [];
    expect(token_command(["new", "grafana", "--scope", "read"], (text) => printed.push(text))).toBe(0);
    const out = printed.join("\n");
    const token = out.split(/\s+/).find((word) => word.startsWith("vgl_"))!;
    const entry = JSON.parse(out.slice(out.indexOf("{")));
    expect(match_declared_token(read([entry]), token)?.scope).toBe("read");
  });

  it("refuses monitors on anything but a push token, and an unknown scope", () => {
    expect(() => token_command(["new", "grafana", "--scope", "read", "--monitor", "x"], () => {})).toThrow(UsageError);
    expect(() => token_command(["new", "grafana", "--scope", "admin"], () => {})).toThrow(UsageError);
  });

  it("is what main runs for token", async () => {
    const printed: string[] = [];
    const original = console.log;
    console.log = (text: string) => void printed.push(text);
    try {
      expect(await main(["token", "new", "ci", "--scope", "push", "--monitor", "nightly"])).toBe(0);
    } finally {
      console.log = original;
    }
    expect(printed.join("\n")).toContain("\"nightly\"");
  });
});

describe("the config migration", () => {
  it("moves an older config.yaml's database, auth and theme into the current form and keeps the monitors", () => {
    const { config, notes } = migrate_config({
      database: { path: "/var/lib/x-monitor/x-monitor.db", write_batch_seconds: 5 },
      auth: { username: "admin", password_file: "/run/secrets/pw", session_hours: 12, remember_days: 30, tokens: [{ name: "ci", scope: "push" }] },
      theme: { scheme: "auto", primary: "#7c3aed", sparkle: "on" },
      plugins: [{ id: "web", type: "http" }],
    }, "/etc/x-monitor/config.yaml");
    expect(config).toEqual({
      database: "/var/lib/x-monitor/x-monitor.db", backups_folder: "/var/lib/x-monitor/backups", plugins_folder: "/etc/x-monitor/plugins", write_batch_seconds: 5,
      tokens: [{ name: "ci", scope: "push" }], session_seconds: 43200, remembered_seconds: 2592000,
      theme: { scheme: "system", colors: { accent: "#7c3aed" } }, plugins: [{ id: "web", type: "http" }],
    });
    expect(notes.some((note) => note.includes("X_MONITOR_PASSWORD_HASH_FILE"))).toBe(true);
    expect(notes.some((note) => note.includes("theme.sparkle"))).toBe(true);
  });

  it("leaves a config already in the current form alone", () => {
    const current = { database: "x.db", backups_folder: "backups" };
    expect(migrate_config(current, "config.json").config).toBe(current);
  });

  it("is what main runs for config migrate", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-monitor-migrate-"));
    const file = join(folder, "config.yaml");
    writeFileSync(file, "database:\n  path: state/x-monitor.db\nplugins: []\n");
    const printed: string[] = [];
    expect(config_command(["migrate", file], (text) => printed.push(text), () => {})).toBe(0);
    expect(JSON.parse(printed.join("\n"))).toMatchObject({ database: "state/x-monitor.db", backups_folder: "state/backups", plugins: [] });
    expect(() => config_command(["convert", file])).toThrow(UsageError);
  });
});

// ── Starting page ────────────────────────────────────────────────────────────

describe("the starting page", () => {
  it("asks a browser to come back, gives machines JSON, and serves everything once ready", async () => {
    const engine = fake_engine([]);
    server = await serve(engine);
    engine.ready = false;
    const page = await server.app.inject({ url: "/monitor/cpu" });
    expect([page.statusCode, page.headers["retry-after"]]).toEqual([503, "5"]);
    expect(page.body).toContain("X-Monitor is starting");
    expect(page.body).toContain("http-equiv=\"refresh\"");
    for (const path of ["/api/summary", "/metrics"]) {
      const machine = await server.app.inject({ url: path, headers: server.admin });
      expect([machine.statusCode, machine.json()]).toEqual([503, { status: "starting" }]);
    }
    engine.ready = true;
    expect((await server.app.inject({ url: "/api/summary", headers: server.admin })).statusCode).toBe(200);
    expect(STARTING_PAGE).toContain("--surface-root");
  });
});
