// X-Nix's view of the fleet via two GETs from the X-Monitor host: /api/drift, whether each deployment's host runs the
// system its flake evaluates to, and /api/coverage, whether each cache holds every target built from the flake's latest
// revision. X-Nix answers both from its last cycle, so this monitor never evaluates a flake itself. Config: url
// (required, X-Monitor-reachable), token_file (a file holding a read-only X-Nix token, `xn_…`), api_timeout,
// drifted_status and pending_status. A drifted host is `drifted_status`, a target not built or not fully pushed
// `pending_status` (both warning by default), and a flake that did not evaluate failed. An unreachable server, a refused
// token or an unreadable reply measured nothing, so it is unavailable.

import { readFileSync } from "node:fs";

import { python_repr } from "@x-tech-laboratories/x-app/python_text";

import { CollectResult, http_request, type HttpResult, type Request, type Result } from "../core/connectors/types.ts";
import { is_status, log_level_of, type Status } from "../shared/status.ts";
import { register_color_rule } from "../shared/ui_registry.ts";
import type { LayoutRow, UISpec } from "../shared/ui_spec.ts";
import { Plugin } from "./base/plugin_base.ts";
import { StatusAccumulator, type PluginConfig } from "./base/plugin_helpers.ts";

// ── The answers ──────────────────────────────────────────────────────────────

export type DriftState = "in_sync" | "drifted" | "evaluating" | "eval_failed" | "unavailable" | "unknown";

export type CoverageState = "pushed" | "partly_pushed" | "not_built" | "eval_failed" | "unchecked";

// One deployment as X-Nix's /api/drift gives it; fields it leaves out are null.
export interface DriftRow {
  id: string;
  name: string;
  host: string | null;
  state: DriftState;
  running: string | null;
  target: string | null;
  reboot_required: boolean | null;
  flake_revision: string | null;
  drift_since_epoch: number | null;
  eval_error: string | null;
}

// One tracked target of one cache, from X-Nix's /api/coverage.
export interface CoverageRow {
  cache: string;
  name: string;
  state: CoverageState;
  target: string | null;
  own: number | null;
  missing_count: number;
  summary: string | null;
  eval_error: string | null;
}

const drift_states: readonly DriftState[] = ["in_sync", "drifted", "evaluating", "eval_failed", "unavailable", "unknown"];
const coverage_states: readonly CoverageState[] = ["pushed", "partly_pushed", "not_built", "eval_failed", "unchecked"];

const number_or_null = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const text_or_null = (value: unknown): string | null => (typeof value === "string" ? value : null);
const is_object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function json_list(text: string, what: string): Record<string, unknown>[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} response was not JSON (${(error as Error).message}): ${python_repr(text.slice(0, 200))}`);
  }
  if (!Array.isArray(data)) throw new Error(`${what} response is not a list: ${python_repr(text.slice(0, 200))}`);
  return data.filter((row) => is_object(row) && typeof row.id === "string");
}

// Reads /api/drift, throwing on anything that is not a list of deployments.
export function parse_drift(text: string): DriftRow[] {
  return json_list(text, "drift").map((row) => ({
    id: String(row.id),
    name: text_or_null(row.name) ?? String(row.id),
    host: text_or_null(row.host),
    state: drift_states.includes(row.state as DriftState) ? (row.state as DriftState) : "unknown",
    running: text_or_null(row.running),
    target: text_or_null(row.target),
    reboot_required: typeof row.reboot_required === "boolean" ? row.reboot_required : null,
    flake_revision: text_or_null(row.flake_revision),
    drift_since_epoch: number_or_null(row.drift_since_epoch),
    eval_error: text_or_null(row.eval_error),
  }));
}

// Reads /api/coverage into one row per cache and target, throwing on anything that is not a list of caches.
export function parse_coverage(text: string): CoverageRow[] {
  return json_list(text, "coverage").flatMap((cache) => {
    const cache_name = text_or_null(cache.name) ?? String(cache.id);
    const targets = Array.isArray(cache.targets) ? cache.targets.filter((row) => is_object(row) && typeof row.name === "string") : [];
    return targets.map((row): CoverageRow => ({
      cache: cache_name,
      name: String(row.name),
      state: coverage_states.includes(row.state as CoverageState) ? (row.state as CoverageState) : "unchecked",
      target: text_or_null(row.target),
      own: number_or_null(row.own),
      missing_count: number_or_null(row.missing_count) ?? 0,
      summary: text_or_null(row.summary),
      eval_error: text_or_null(row.eval_error),
    }));
  });
}

// "3h", "2.5d": an age in seconds, short.
function short_age(seconds: number): string {
  const hours = seconds / 3600;
  if (hours < 1) return `${Math.max(0, Math.trunc(seconds / 60))}m`;
  if (hours < 48) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

const drift_labels: Record<DriftState, string> = {
  in_sync: "In sync", drifted: "Drifted", evaluating: "Evaluating", eval_failed: "Evaluation failed", unavailable: "Unreachable", unknown: "Unknown",
};

const coverage_labels: Record<CoverageState, string> = {
  pushed: "Pushed", partly_pushed: "Partly pushed", not_built: "Not built", eval_failed: "Evaluation failed", unchecked: "Not checked",
};

// ── Monitor ──────────────────────────────────────────────────────────────────

const default_layout: LayoutRow[] = [
  ["host_card", "in_sync_card", "drifted_card", "pushed_card", "not_pushed_card"],
  ["deployments"],
  ["targets"],
  ["chart"],
  ["events"],
];

export class XNix extends Plugin {
  override readonly RUNS_ON_AGENT = false;
  readonly url: string | null;
  readonly token_file: string | null;
  readonly api_timeout: number;
  readonly drifted_status: Status;
  readonly pending_status: Status;
  // The last answers read, for the page's tables; empty until a poll reads them.
  drift: DriftRow[] = [];
  coverage: CoverageRow[] = [];
  private token_error: string | null = null;

  constructor(name: string, config: PluginConfig) {
    super(name, config);
    this.url = (config.url as string | null | undefined) || null;
    this.token_file = (config.token_file as string | null | undefined) || null;
    this.api_timeout = Math.trunc(Number(config.api_timeout ?? 10));
    this.drifted_status = XNix.status_option(config.drifted_status, "drifted_status");
    this.pending_status = XNix.status_option(config.pending_status, "pending_status");
  }

  private static status_option(value: unknown, option: string): Status {
    const status = String(value ?? "warning");
    if (!is_status(status)) throw new Error(`${option}: '${status}' is not a valid Status`);
    return status;
  }

  // The bearer header, read from token_file on every poll so a replaced token takes effect without a restart.
  private headers(): Record<string, string> | null {
    this.token_error = null;
    if (!this.token_file) return null;
    try {
      return { Authorization: `Bearer ${readFileSync(this.token_file, "utf8").trim()}` };
    } catch (error) {
      this.token_error = `Could not read token_file: ${(error as Error).message}`;
      return null;
    }
  }

  override requests(): Request[] {
    if (!this.url) return [];
    const headers = this.headers();
    if (this.token_error) return [];
    const base = this.url.replace(/\/+$/, "");
    return ["drift", "coverage"].map((path) => http_request(`${base}/api/${path}`, { timeout: this.api_timeout, headers }));
  }

  override parse_results(results: Result[]): CollectResult {
    if (!this.url) return CollectResult.unavailable("No 'url' configured");
    if (this.token_error) return CollectResult.unavailable(this.token_error);
    if (results.length < 2) return CollectResult.unavailable("No result for this cycle");
    for (const result of results as HttpResult[]) {
      if (result.error !== null) return CollectResult.unavailable(`Failed to reach X-Nix: ${result.error}`);
      if (result.status_code === 401 || result.status_code === 403) return CollectResult.unavailable(`X-Nix refused the token (HTTP ${result.status_code}); set token_file to a read-only X-Nix token`);
      if (result.status_code !== 200) return CollectResult.unavailable(`X-Nix returned HTTP ${result.status_code}`);
    }
    try {
      this.drift = parse_drift((results[0] as HttpResult).text);
      this.coverage = parse_coverage((results[1] as HttpResult).text);
    } catch (error) {
      return CollectResult.unavailable((error as Error).message);
    }
    return this.judge();
  }

  // The status, counts and log lines for the answers just read.
  private judge(): CollectResult {
    const accumulator = new StatusAccumulator();
    const logs: [string, string][] = [];
    const flag = (status: Status, text: string) => {
      accumulator.escalate(status, text);
      logs.push([text, log_level_of(status)]);
    };
    for (const row of this.drift) {
      if (row.state === "drifted") flag(this.drifted_status, `${row.name}: runs another system than its flake's${row.drift_since_epoch ? ` for ${short_age(Date.now() / 1000 - row.drift_since_epoch)}` : ""}`);
      else if (row.state === "eval_failed") flag("failed", `${row.name}: its flake did not evaluate: ${(row.eval_error ?? "").trim().slice(0, 200)}`);
    }
    for (const row of this.coverage) {
      if (row.state === "not_built") flag(this.pending_status, `${row.cache} ${row.name}: not built from the latest revision`);
      else if (row.state === "partly_pushed") flag(this.pending_status, `${row.cache} ${row.name}: ${row.missing_count} paths not in the cache`);
      else if (row.state === "eval_failed") flag("failed", `${row.cache} ${row.name}: did not evaluate: ${(row.eval_error ?? "").trim().slice(0, 200)}`);
    }
    const drift_count = (state: DriftState) => this.drift.filter((row) => row.state === state).length;
    const pushed = this.coverage.filter((row) => row.state === "pushed").length;
    const not_pushed = this.coverage.filter((row) => row.state === "partly_pushed" || row.state === "not_built").length;
    logs.unshift([`${drift_count("in_sync")} of ${this.drift.length} deployments in sync, ${pushed} of ${this.coverage.length} targets pushed`, "INFO"]);
    return new CollectResult({
      metrics: {
        deployments: this.drift.length,
        deployments_in_sync: drift_count("in_sync"),
        deployments_drifted: drift_count("drifted"),
        deployments_eval_failed: drift_count("eval_failed"),
        targets: this.coverage.length,
        targets_pushed: pushed,
        targets_not_pushed: not_pushed,
        targets_eval_failed: this.coverage.filter((row) => row.state === "eval_failed").length,
      },
      logs,
      status: accumulator.status,
    });
  }

  // ── Page ─────────────────────────────────────────────────────────────────

  drift_color(state: unknown): Status | null {
    if (state === "in_sync") return "online";
    if (state === "drifted") return this.drifted_status;
    if (state === "eval_failed") return "failed";
    if (state === "unavailable") return "unavailable";
    return null;
  }

  coverage_color(state: unknown): Status | null {
    if (state === "pushed") return "online";
    if (state === "partly_pushed" || state === "not_built") return this.pending_status;
    if (state === "eval_failed") return "failed";
    return null;
  }

  // Each deployment, the ones needing attention first.
  get deployment_rows(): Record<string, unknown>[] {
    const order = (row: DriftRow) => ["eval_failed", "drifted", "unavailable", "evaluating", "unknown", "in_sync"].indexOf(row.state);
    return [...this.drift].sort((first, second) => order(first) - order(second) || first.name.localeCompare(second.name)).map((row) => ({
      id: row.id,
      name: row.host && row.host !== row.name ? `${row.name} · ${row.host}` : row.name,
      state: row.state,
      state_text: drift_labels[row.state],
      since: row.state === "drifted" && row.drift_since_epoch ? `${short_age(Date.now() / 1000 - row.drift_since_epoch)}` : "--",
      reboot: row.reboot_required === null ? "--" : row.reboot_required ? "Yes" : "No",
      revision: row.flake_revision ? row.flake_revision.slice(0, 12) : "--",
      running: row.running ?? "--",
      target: row.target ?? "--",
    }));
  }

  // Each cache's targets, the ones needing attention first.
  get target_rows(): Record<string, unknown>[] {
    const order = (row: CoverageRow) => ["eval_failed", "not_built", "partly_pushed", "unchecked", "pushed"].indexOf(row.state);
    return [...this.coverage].sort((first, second) => order(first) - order(second) || first.cache.localeCompare(second.cache) || first.name.localeCompare(second.name)).map((row) => ({
      key: `${row.cache}:${row.name}`,
      cache: row.cache,
      name: row.name,
      state: row.state,
      state_text: coverage_labels[row.state],
      missing: row.state === "partly_pushed" ? (row.own !== null ? `${row.missing_count} of ${row.own}` : String(row.missing_count)) : "--",
      target: row.target ?? "--",
    }));
  }

  override get UI_SPEC(): UISpec {
    return {
      layout: default_layout,
      cards: {
        in_sync_card: { metric: "deployments_in_sync", title: "IN SYNC", format: "int" },
        drifted_card: { metric: "deployments_drifted", title: "DRIFTED", format: "int", color: "x_nix_count" },
        pushed_card: { metric: "targets_pushed", title: "TARGETS PUSHED", format: "int" },
        not_pushed_card: { metric: "targets_not_pushed", title: "NOT PUSHED", format: "int", color: "x_nix_count" },
      },
      tables: {
        deployments: {
          title: "Deployments",
          row_key: "id",
          rows_attr: "deployment_rows",
          columns: [
            { name: "name", label: "Deployment", field: "name", sortable: true, align: "left" },
            { name: "state", label: "Drift", field: "state_text", sortable: true, align: "left", cell_color_by: (row) => this.drift_color(row.state) },
            { name: "since", label: "Drifted for", field: "since", align: "right" },
            { name: "reboot", label: "Reboot needed", field: "reboot", align: "left" },
            { name: "revision", label: "Flake revision", field: "revision", align: "left" },
            { name: "running", label: "Running", field: "running", align: "left" },
            { name: "target", label: "Flake's system", field: "target", align: "left" },
          ],
        },
        targets: {
          title: "Cache coverage",
          row_key: "key",
          rows_attr: "target_rows",
          columns: [
            { name: "cache", label: "Cache", field: "cache", sortable: true, align: "left" },
            { name: "name", label: "Target", field: "name", sortable: true, align: "left" },
            { name: "state", label: "Coverage", field: "state_text", sortable: true, align: "left", cell_color_by: (row) => this.coverage_color(row.state) },
            { name: "missing", label: "Missing paths", field: "missing", align: "right" },
            { name: "target", label: "Store path", field: "target", align: "left" },
          ],
        },
      },
      chart: { metric: "deployments_drifted", title: "DRIFTED DEPLOYMENTS" },
      events: true,
    };
  }
}

// ── Page rules ───────────────────────────────────────────────────────────────

register_color_rule("x_nix_count", (value) => (value === null ? null : value > 0 ? "warning" : "online"));
