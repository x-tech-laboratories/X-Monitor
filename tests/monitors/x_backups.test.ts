import { describe, expect, it } from "vitest";

import { http_result } from "../../src/core/connectors/types.ts";
import type { PluginConfig } from "../../src/monitors/base/plugin_helpers.ts";
import { parse_report, repository_label, short_age, status_of, XBackups } from "../../src/monitors/x_backups.ts";
import { make_plugin, run_requests, store_of } from "../harness.ts";

const base_config: PluginConfig = { name: "backups", id: "backups", url: "http://backups.test:7710/", ssh_config: { host: "test.host" } };

const day = (date: string, archives: number, failed_backups = 0) => ({ day: date, archives, failed_backups });

function report(status = "warning") {
  return JSON.stringify({
    status,
    counts: { total: 2, ok: 1, warning: 1, critical: 0 },
    calendar_days: 2,
    repositories: [
      {
        id: "home:orbit:vault", name: "home", host: "orbit", job: "home", repository: "vault", poll: "online", level: "ok", reasons: [],
        last_backup_epoch: 1, backup_age: 3600, max_age: 86400, warn_age: 0, archive_count: 12,
        checks: { passed: true, oldest_ok_epoch: 5 }, canary: null, days: [day("2026-12-08", 1), day("2026-12-09", 2)],
      },
      {
        id: "media", name: "media", host: "tide", job: "media", repository: "media", poll: "online", level: "warning",
        reasons: [{ level: "warning", text: "last backup 20 hours ago, warning at 12 hours" }],
        last_backup_epoch: 1, backup_age: 72000, max_age: 86400, warn_age: 43200, archive_count: 3,
        checks: null, canary: { ok: false, checked_epoch: 9 }, days: [day("2026-12-08", 0, 1), day("2026-12-09", 0)],
      },
    ],
  });
}

const plugin = () => make_plugin(XBackups, base_config);
const latest_status = (monitor: XBackups) => store_of(monitor).store.statuses.get("backups")?.state ?? null;
const latest_metric = (monitor: XBackups, name: string) => store_of(monitor).latest_metric("backups", name)?.value ?? null;

describe("the health report", () => {
  it("reads each repository, leaving fields an older X-Backups lacks null", () => {
    const parsed = parse_report(JSON.stringify({ status: "ok", repositories: [{ id: "old", poll: "online", level: "ok", reasons: [] }] }));
    expect(parsed.repositories[0]).toMatchObject({ id: "old", name: "old", backup_age: null, checks: null, canary: null, days: null });
  });

  it("keeps a day's state, or works it out when X-Backups does not give one", () => {
    const parsed = parse_report(report());
    expect(parsed.repositories[1]!.days!.map((entry) => entry.state)).toEqual(["fail", "none"]);
    const given = parse_report(JSON.stringify({ status: "ok", repositories: [{ id: "a", level: "ok", days: [{ ...day("2026-12-09", 0), state: "warn" }] }] }));
    expect(given.repositories[0]!.days![0]!.state).toBe("warn");
  });

  it("refuses what is not a report", () => {
    expect(() => parse_report("<html>")).toThrow("not JSON");
    expect(() => parse_report(JSON.stringify({ status: "fine" }))).toThrow("not an X-Backups health report");
  });

  it("maps X-Backups' levels onto statuses", () => {
    expect([status_of("ok"), status_of("warning"), status_of("critical")]).toEqual(["online", "warning", "failed"]);
  });

  it("names a repository by its repository, job and host", () => {
    const parsed = parse_report(report());
    expect(repository_label(parsed.repositories[0]!)).toBe("vault · home on orbit");
    expect(repository_label(parsed.repositories[1]!)).toBe("media · on tide");
  });

  it("writes ages short", () => {
    expect([short_age(null), short_age(120), short_age(3 * 3600), short_age(3 * 86400)]).toEqual(["never", "2m", "3.0h", "3.0d"]);
  });
});

describe("the monitor", () => {
  it("asks the server's health without signing in", () => {
    expect(plugin().requests()).toMatchObject([{ kind: "http", url: "http://backups.test:7710/api/health", headers: null }]);
  });

  it("takes X-Backups' level, counts each level and keeps the report for the overview", () => {
    const monitor = plugin();
    run_requests(monitor, () => http_result(200, report()));

    expect(latest_status(monitor)).toBe("warning");
    expect(latest_metric(monitor, "repositories")).toBe(2);
    expect(latest_metric(monitor, "repositories_warning")).toBe(1);
    expect(latest_metric(monitor, "repositories_critical")).toBe(0);
    expect(latest_metric(monitor, "stalest_backup_hours")).toBe(20);
    expect(monitor.report?.repositories.map((row) => row.id)).toEqual(["home:orbit:vault", "media"]);
  });

  it("reads the report a critical server answers with 503 and fails", () => {
    const monitor = plugin();
    run_requests(monitor, () => http_result(503, report("critical")));
    expect(latest_status(monitor)).toBe("failed");
  });

  it("is unavailable when the server cannot be read", () => {
    const monitor = plugin();
    run_requests(monitor, () => http_result(502, "bad gateway"));
    expect(latest_status(monitor)).toBe("unavailable");
    expect(monitor.report).toBeNull();
  });

  it("lists the repositories stalest first, with how many days each backed up", () => {
    const monitor = plugin();
    run_requests(monitor, () => http_result(200, report()));

    expect(monitor.repository_rows.map((row) => [row.id, row.last_backup, row.days, row.canary])).toEqual([
      ["media", "20.0h ago", "0/2", "failed"],
      ["home:orbit:vault", "1.0h ago", "2/2", "--"],
    ]);
    expect(XBackups.level_color({ level: "warning" })).toBe("warning");
  });
});
