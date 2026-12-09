// X-Backups' health via one GET of its open /api/health from the X-Monitor host. Config: url (required, X-Monitor-reachable),
// api_timeout. X-Backups' own level sets the status (ok online, warning warning, critical failed), the counts per level
// and the stalest backup are recorded as metrics, and the last report is kept so the overview can draw each repository's
// backup age and its last 30 days. An unreachable server or an unreadable reply measured nothing, so it is unavailable.

import { python_repr } from "@x-tech-laboratories/x-app/python_text";

import { CollectResult, http_request, type HttpResult, type Request, type Result } from "../core/connectors/types.ts";
import type { Status } from "../shared/status.ts";
import { register_color_rule, register_formatter } from "../shared/ui_registry.ts";
import type { LayoutRow, UISpec } from "../shared/ui_spec.ts";
import { Plugin } from "./base/plugin_base.ts";
import type { PluginConfig } from "./base/plugin_helpers.ts";

// ── The report ───────────────────────────────────────────────────────────────

export type BackupLevel = "ok" | "warning" | "critical";

export type DayState = "pass" | "warn" | "fail" | "none";

export interface BackupDay {
  day: string;
  archives: number;
  failed_backups: number;
  // How X-Backups judged the day; worked out here for an X-Backups that does not say.
  state: DayState;
}

// One repository target as X-Backups' /api/health gives it; fields an older X-Backups leaves out are null.
export interface BackupRepository {
  id: string;
  name: string;
  host: string | null;
  job: string | null;
  repository: string | null;
  level: BackupLevel;
  reasons: { level: string; text: string }[];
  last_backup_epoch: number | null;
  backup_age: number | null;
  max_age: number | null;
  warn_age: number | null;
  archive_count: number | null;
  checks: { passed: boolean; oldest_ok_epoch: number | null } | null;
  canary: { ok: boolean; checked_epoch: number } | null;
  days: BackupDay[] | null;
}

export interface BackupReport {
  status: BackupLevel;
  repositories: BackupRepository[];
}

const levels: readonly BackupLevel[] = ["ok", "warning", "critical"];
const day_states: readonly DayState[] = ["pass", "warn", "fail", "none"];

const number_or_null = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const text_or_null = (value: unknown): string | null => (typeof value === "string" ? value : null);

function read_days(value: unknown): BackupDay[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((day) => typeof day === "object" && day !== null && typeof day.day === "string")
    .map((day) => {
      const archives = number_or_null(day.archives) ?? 0;
      const failed_backups = number_or_null(day.failed_backups) ?? 0;
      const state: DayState = day_states.includes(day.state) ? day.state : archives > 0 ? (failed_backups > 0 ? "warn" : "pass") : failed_backups > 0 ? "fail" : "none";
      return { day: String(day.day), archives, failed_backups, state };
    });
}

function read_repository(value: Record<string, unknown>): BackupRepository {
  const checks = value.checks as Record<string, unknown> | null | undefined;
  const canary = value.canary as Record<string, unknown> | null | undefined;
  const id = String(value.id);
  return {
    id,
    name: text_or_null(value.name) ?? id,
    host: text_or_null(value.host),
    job: text_or_null(value.job),
    repository: text_or_null(value.repository),
    level: levels.includes(value.level as BackupLevel) ? (value.level as BackupLevel) : "warning",
    reasons: Array.isArray(value.reasons) ? (value.reasons as { level: string; text: string }[]) : [],
    last_backup_epoch: number_or_null(value.last_backup_epoch),
    backup_age: number_or_null(value.backup_age),
    max_age: number_or_null(value.max_age),
    warn_age: number_or_null(value.warn_age),
    archive_count: number_or_null(value.archive_count),
    checks: checks && typeof checks.passed === "boolean" ? { passed: checks.passed, oldest_ok_epoch: number_or_null(checks.oldest_ok_epoch) } : null,
    canary: canary && typeof canary.ok === "boolean" ? { ok: canary.ok, checked_epoch: number_or_null(canary.checked_epoch) ?? 0 } : null,
    days: read_days(value.days),
  };
}

// Reads the health report, throwing on anything that is not one.
export function parse_report(text: string): BackupReport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`health response was not JSON (${(error as Error).message}): ${python_repr(text.slice(0, 200))}`);
  }
  if (typeof data !== "object" || data === null || !levels.includes((data as Record<string, unknown>).status as BackupLevel) || !Array.isArray((data as Record<string, unknown>).repositories)) {
    throw new Error(`response is not an X-Backups health report: ${python_repr(text.slice(0, 200))}`);
  }
  const report = data as { status: BackupLevel; repositories: Record<string, unknown>[] };
  return { status: report.status, repositories: report.repositories.filter((row) => typeof row === "object" && row !== null && "id" in row).map(read_repository) };
}

// The X-Monitor status for an X-Backups level.
export function status_of(level: BackupLevel): Status {
  return level === "ok" ? "online" : level === "warning" ? "warning" : "failed";
}

// A repository's name with the host and job it belongs to, such as "home on orbit".
export function repository_label(row: BackupRepository): string {
  const parts = [row.job && row.job !== row.repository ? row.job : null, row.host ? `on ${row.host}` : null].filter(Boolean);
  return parts.length > 0 ? `${row.repository ?? row.name} · ${parts.join(" ")}` : row.name;
}

// "3h", "2.5d": an age in seconds, short.
export function short_age(seconds: number | null): string {
  if (seconds === null) return "never";
  const hours = seconds / 3600;
  if (hours < 1) return `${Math.max(0, Math.trunc(seconds / 60))}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

// ── Monitor ──────────────────────────────────────────────────────────────────

const default_layout: LayoutRow[] = [
  ["host_card", "repositories_card", "critical_card", "warning_card", "stalest_card"],
  ["repositories"],
  ["chart"],
  ["events"],
];

export class XBackups extends Plugin {
  override readonly RUNS_ON_AGENT = false;
  readonly url: string | null;
  readonly api_timeout: number;
  // The last report read, for the overview's backup meters and calendar; null until a poll reads one.
  report: BackupReport | null = null;

  constructor(name: string, config: PluginConfig) {
    super(name, config);
    this.url = (config.url as string | null | undefined) ?? null;
    this.api_timeout = Math.trunc(Number(config.api_timeout ?? 10));
  }

  override requests(): Request[] {
    if (!this.url) return [];
    return [http_request(`${this.url.replace(/\/+$/, "")}/api/health`, { timeout: this.api_timeout })];
  }

  // Reads the report X-Backups answers with 200, or 503 when a repository is critical.
  override parse_results(results: Result[]): CollectResult {
    if (results.length === 0) return CollectResult.unavailable("No 'url' configured");
    const result = results[0] as HttpResult;
    if (result.error !== null) return CollectResult.unavailable(`Failed to reach X-Backups: ${result.error}`);
    if (result.status_code !== 200 && result.status_code !== 503) return CollectResult.unavailable(`X-Backups returned HTTP ${result.status_code}`);

    let report: BackupReport;
    try {
      report = parse_report(result.text);
    } catch (error) {
      return CollectResult.unavailable((error as Error).message);
    }
    this.report = report;

    const count = (level: BackupLevel) => report.repositories.filter((row) => row.level === level).length;
    const ages = report.repositories.map((row) => row.backup_age).filter((age) => age !== null);
    const metrics: Record<string, number> = {
      repositories: report.repositories.length,
      repositories_ok: count("ok"),
      repositories_warning: count("warning"),
      repositories_critical: count("critical"),
    };
    if (ages.length > 0) metrics.stalest_backup_hours = Math.max(...ages) / 3600;

    const status = status_of(report.status);
    const troubled = report.repositories.filter((row) => row.level !== "ok");
    const logs: [string, string][] = troubled.length === 0
      ? [[`${report.repositories.length} repositories healthy`, "INFO"]]
      : troubled.map((row) => [`${repository_label(row)}: ${row.reasons.map((reason) => reason.text).join("; ") || row.level}`, row.level === "critical" ? "ERROR" : "WARNING"]);
    return new CollectResult({ metrics, logs, status });
  }

  // Each repository in the last report, the stalest against its max age first.
  get repository_rows(): Record<string, unknown>[] {
    const rows = [...(this.report?.repositories ?? [])];
    const stale = (row: BackupRepository) => (row.backup_age === null ? Infinity : row.backup_age / (row.max_age || 1));
    return rows.sort((first, second) => stale(second) - stale(first)).map((row) => ({
      id: row.id,
      name: repository_label(row),
      level: row.level,
      last_backup: row.backup_age === null ? "never" : `${short_age(row.backup_age)} ago`,
      max_age: row.max_age === null ? "--" : short_age(row.max_age),
      checks: row.checks === null ? "--" : row.checks.passed ? "passed" : "failed",
      canary: row.canary === null ? "--" : row.canary.ok ? "passed" : "failed",
      days: row.days === null ? "--" : `${row.days.filter((day) => day.archives > 0).length}/${row.days.length}`,
      reasons: row.reasons.map((reason) => reason.text).join("; ") || "--",
    }));
  }

  static level_color(row: Record<string, unknown>): Status | null {
    return levels.includes(row.level as BackupLevel) ? status_of(row.level as BackupLevel) : null;
  }

  override get UI_SPEC(): UISpec {
    return {
      layout: default_layout,
      cards: {
        repositories_card: { metric: "repositories", title: "REPOSITORIES", format: "int" },
        critical_card: { metric: "repositories_critical", title: "CRITICAL", format: "int", color: "x_backups_critical" },
        warning_card: { metric: "repositories_warning", title: "WARNING", format: "int", color: "x_backups_warning" },
        stalest_card: { metric: "stalest_backup_hours", title: "STALEST BACKUP", format: "x_backups_age" },
      },
      tables: {
        repositories: {
          title: "Repositories, stalest first",
          row_key: "id",
          rows_attr: "repository_rows",
          columns: [
            { name: "name", label: "Repository", field: "name", sortable: true, align: "left" },
            { name: "level", label: "Health", field: "level", sortable: true, align: "left", cell_color_by: XBackups.level_color },
            { name: "last_backup", label: "Last backup", field: "last_backup", align: "right" },
            { name: "max_age", label: "Max age", field: "max_age", align: "right" },
            { name: "checks", label: "Checks", field: "checks", align: "left" },
            { name: "canary", label: "Canary", field: "canary", align: "left" },
            { name: "days", label: "Days backed up", field: "days", align: "right" },
            { name: "reasons", label: "Why", field: "reasons", align: "left" },
          ],
        },
      },
      chart: { metric: "stalest_backup_hours", title: "HOURS SINCE THE STALEST BACKUP" },
      events: true,
    };
  }
}

// ── Page rules ───────────────────────────────────────────────────────────────

register_color_rule("x_backups_critical", (value) => (value === null ? null : value > 0 ? "failed" : "online"));
register_color_rule("x_backups_warning", (value) => (value === null ? null : value > 0 ? "warning" : "online"));
register_formatter("x_backups_age", (value) => (value === null ? "--" : `${short_age(value * 3600)} ago`));
