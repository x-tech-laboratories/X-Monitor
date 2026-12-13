import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { http_result, type HttpRequest, type Request } from "../../src/core/connectors/types.ts";
import type { PluginConfig } from "../../src/monitors/base/plugin_helpers.ts";
import { parse_coverage, parse_drift, XNix } from "../../src/monitors/x_nix.ts";
import { make_plugin, run_requests, store_of } from "../harness.ts";

const token_file = join(mkdtempSync(join(tmpdir(), "x-nix-monitor-")), "token");
writeFileSync(token_file, "xn_secret\n");

const base_config: PluginConfig = { name: "nix", id: "nix", url: "https://nix.test/", token_file, ssh_config: { host: "test.host" } };

const deployment = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, host: id, configuration: id, state, status: "online", running: `/nix/store/${id}-run`, booted: null,
  target: `/nix/store/${id}-target`, reboot_required: false, flake_revision: "0123456789abcdef", checked_epoch: 1,
  evaluated_epoch: 1, drift_since_epoch: null, in_sync_since_epoch: null, eval_error: null, ...extra,
});

const target = (name: string, state: string, extra: Record<string, unknown> = {}) => ({
  name, state, target: `/nix/store/${name}`, own: 10, missing_count: 0, status: "online", summary: null, eval_error: null, ...extra,
});

function drift(...rows: unknown[]) {
  return JSON.stringify(rows.length > 0 ? rows : [deployment("odin", "in_sync"), deployment("thor", "in_sync")]);
}

function coverage(...targets: unknown[]) {
  const list = targets.length > 0 ? targets : [target("odin", "pushed"), target("thor", "pushed")];
  return JSON.stringify([{ id: "attic", name: "Attic", cache_url: "https://cache.test/main", status: "online", revision: "abc", counts: {}, targets: list }]);
}

function answer(drift_text: string, coverage_text: string, status = 200) {
  return (request: Request) => http_result(status, (request as HttpRequest).url.endsWith("/api/drift") ? drift_text : coverage_text);
}

const plugin = (extra: PluginConfig = {}) => make_plugin(XNix, { ...base_config, ...extra });
const latest_status = (monitor: XNix) => store_of(monitor).store.statuses.get("nix")?.state ?? null;
const latest_metric = (monitor: XNix, name: string) => store_of(monitor).latest_metric("nix", name)?.value ?? null;

describe("X-Nix's answers", () => {
  it("reads deployments, taking an unknown state as unknown", () => {
    const rows = parse_drift(JSON.stringify([deployment("odin", "drifted"), { id: "old", state: "new-state" }, { name: "no id" }]));
    expect(rows.map((row) => [row.id, row.state])).toEqual([["odin", "drifted"], ["old", "unknown"]]);
    expect(rows[1]).toMatchObject({ name: "old", host: null, reboot_required: null });
  });

  it("flattens each cache's targets", () => {
    const rows = parse_coverage(coverage(target("odin", "partly_pushed", { missing_count: 3 }), target("thor", "odd")));
    expect(rows.map((row) => [row.cache, row.name, row.state, row.missing_count])).toEqual([["Attic", "odin", "partly_pushed", 3], ["Attic", "thor", "unchecked", 0]]);
  });

  it("refuses what is not a list", () => {
    expect(() => parse_drift("<html>")).toThrow("not JSON");
    expect(() => parse_coverage(JSON.stringify({ error: "nope" }))).toThrow("not a list");
  });
});

describe("the monitor", () => {
  it("asks for drift and coverage with the token from token_file", () => {
    expect(plugin().requests()).toMatchObject([
      { kind: "http", url: "https://nix.test/api/drift", headers: { Authorization: "Bearer xn_secret" } },
      { kind: "http", url: "https://nix.test/api/coverage", headers: { Authorization: "Bearer xn_secret" } },
    ]);
  });

  it("is online when every host runs its flake's system and every target is pushed", () => {
    const monitor = plugin();
    run_requests(monitor, answer(drift(), coverage()));
    expect(latest_status(monitor)).toBe("online");
    expect(latest_metric(monitor, "deployments_in_sync")).toBe(2);
    expect(latest_metric(monitor, "targets_pushed")).toBe(2);
  });

  it("warns on a drifted host or a target not pushed, and fails on a flake that did not evaluate", () => {
    const warned = plugin();
    run_requests(warned, answer(drift(deployment("odin", "drifted", { drift_since_epoch: Date.now() / 1000 - 7200 }), deployment("thor", "in_sync")), coverage(target("odin", "not_built"))));
    expect(latest_status(warned)).toBe("warning");
    expect(latest_metric(warned, "deployments_drifted")).toBe(1);
    expect(latest_metric(warned, "targets_not_pushed")).toBe(1);
    expect(warned.deployment_rows.map((row) => [row.id, row.state_text, row.since])).toEqual([["odin", "Drifted", "2.0h"], ["thor", "In sync", "--"]]);

    const failed = plugin();
    run_requests(failed, answer(drift(deployment("odin", "eval_failed", { eval_error: "boom" })), coverage()));
    expect(latest_status(failed)).toBe("failed");
  });

  it("takes the drifted and pending statuses from the config", () => {
    const monitor = plugin({ drifted_status: "failed", pending_status: "online" });
    run_requests(monitor, answer(drift(deployment("odin", "drifted")), coverage(target("odin", "partly_pushed", { missing_count: 4 }))));
    expect(latest_status(monitor)).toBe("failed");
    expect(monitor.target_rows[0]).toMatchObject({ state_text: "Partly pushed", missing: "4 of 10" });
    expect(monitor.coverage_color("partly_pushed")).toBe("online");
    expect(() => plugin({ drifted_status: "bad" })).toThrow("not a valid Status");
  });

  it("does not judge hosts being evaluated or unreachable, but shows them", () => {
    const monitor = plugin();
    run_requests(monitor, answer(drift(deployment("odin", "evaluating"), deployment("thor", "unavailable")), coverage(target("odin", "unchecked"))));
    expect(latest_status(monitor)).toBe("online");
    expect(monitor.drift_color("unavailable")).toBe("unavailable");
    expect(monitor.deployment_rows.map((row) => row.id)).toEqual(["thor", "odin"]);
  });

  it("is unavailable when X-Nix cannot be read, refuses the token, or the token cannot be read", () => {
    const refused = plugin();
    run_requests(refused, answer(drift(), coverage(), 401));
    expect(latest_status(refused)).toBe("unavailable");

    const garbled = plugin();
    run_requests(garbled, answer("<html>", coverage()));
    expect(latest_status(garbled)).toBe("unavailable");

    const unread = plugin({ token_file: join(tmpdir(), "x-nix-monitor-missing-token") });
    expect(unread.requests()).toEqual([]);
    run_requests(unread);
    expect(latest_status(unread)).toBe("unavailable");

    const unset = plugin({ url: null });
    expect(unset.requests()).toEqual([]);
    run_requests(unset);
    expect(latest_status(unset)).toBe("unavailable");
  });

  it("asks without a token when none is configured", () => {
    expect(plugin({ token_file: null }).requests()[0]).toMatchObject({ headers: null });
  });
});
