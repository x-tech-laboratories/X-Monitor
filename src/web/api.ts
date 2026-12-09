// The calls the page makes, named once here over the server's "monitor" host table, with the shapes they answer
// with, which the server's page-view builders (src/server/views/) make.

import { data_watch, host_table, page } from "@x-tech-laboratories/x-app/app/web/page";

import type { MonitorCall } from "../shared/monitor_api.ts";
import type { ActionReply, MonitorPageView } from "../shared/page_view.ts";
import type { Status } from "../shared/status.ts";
import type { StripState } from "../shared/charts.ts";

// Bumped whenever the server says something changed, so every open view loads again.
export const changes = data_watch;

// An open view loads again on each change the server announces, and each minute for ages that change on their own.
export const live = { watch: changes, refresh_in_milliseconds: 60_000 };

// The event the server tells of the engine's changes by, as src/server/services.ts sends it.
export const MONITOR_CHANGES_EVENT = "monitor_changes";

// Every view loads again when the engine tells of a change; called once the page's host is set.
export function follow_monitor_changes(): () => void {
  return page().on_event?.(MONITOR_CHANGES_EVENT, () => changes.bump()) ?? (() => undefined);
}

// One call of the server's "monitor" table, which the page reaches once it has read what its host answers.
function call<Result>(name: MonitorCall, ...args: unknown[]): Promise<Result> {
  const table = host_table<Record<MonitorCall, (...args: never[]) => unknown>>("monitor");
  if (table === null) return Promise.reject(new Error("This X-Monitor server does not answer the monitor calls."));
  return (table[name] as unknown as (...args: unknown[]) => Promise<Result>)(...args);
}

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface TreeNode {
  id: string;
  monitor: string;
  label: string;
  state: Status;
  children?: TreeNode[];
}

export interface SidebarSettings {
  drawer_width: number;
  expanded: string[];
  accordion: boolean;
}

export interface SidebarView {
  nodes: TreeNode[];
  settings: SidebarSettings;
}

export interface HostTile {
  id: string;
  name: string;
  state: string;
  caption: string;
  counts: Record<string, number>;
}

export interface FleetView {
  hosts: HostTile[];
  reachability: { id: string; host: string; name: string; metric: string; states: StripState[]; share_text: string }[];
  deploys: { id: string; name: string; state: string; caption: string }[] | null;
  findings: { id: string; name: string; vulnerable: number; suspected: number; noted: number; text: string }[] | null;
  backups: BackupsSection | null;
}

export interface BackupDay {
  day: string;
  archives: number;
  failed_backups: number;
  state: "pass" | "warn" | "fail" | "none";
}

// Each X-Backups repository's backup age, the stalest first, and its last 30 days.
export interface BackupsSection {
  meters: { id: string; monitor_id: string; label: string; value_text: string; percent: number; state: string; marks: number[]; title: string }[];
  days: string[];
  calendar: { id: string; monitor_id: string; label: string; days: BackupDay[] }[];
}

export interface MonitorRow {
  id: string;
  name: string;
  type: string;
  host: string;
  status: string;
  status_key: string;
  status_badge: string;
}

export interface OverviewView {
  monitor_count: number;
  lede: string;
  fleet: FleetView | null;
  status_counts: Record<string, number>;
  type_tiles: { name: string; value: number; status: string; breakdown: string }[];
  monitors: MonitorRow[];
  recent_metrics: Record<string, unknown>[];
  recent_events: Record<string, unknown>[];
}

export interface EventRow {
  timestamp: string;
  level: string;
  target: string;
  message: string;
}

export interface ScheduleRow {
  id: string;
  monitor_id: string;
  monitor: string;
  action: string;
  cron: string;
  next: string;
  last: string;
  outcome: string;
  outcome_badge: string;
  message: string;
}

export interface EntryRow {
  key: string;
  monitor_id: string;
  epoch: number;
  time: string;
  host: string;
  unit: string;
  priority: number;
  priority_name: string;
  priority_badge: string;
  message: string;
  parent?: string | null;
  group?: string;
}

export interface LogsView {
  monitors: { id: string; target: string }[];
  default_limit: number;
}

export interface NotificationsView {
  channels: { id: string; type: string }[];
  windows: { name: string; describe: string; active: boolean }[];
  muted: { id: string; name: string }[];
}

export interface JobLog {
  id: number;
  title: string;
  summary: string;
  command: string;
  error: string | null;
  running: boolean;
  lines: { seq: number; stream: string; message: string; timestamp: string }[];
}

// ── Calls ────────────────────────────────────────────────────────────────────

// What a toggle or cell toggle sends.
export interface ToggleRequest {
  action_id: string;
  args?: Record<string, unknown>;
  wanted: boolean;
  label: string;
  row_key?: unknown;
}

export const calls = {
  sidebar: () => call<SidebarView>("get_sidebar"),
  save_ui_setting: (key: string, value: string) => call<void>("set_ui_setting", key, value),
  overview: () => call<OverviewView>("get_overview"),
  monitor: (id: string) => call<MonitorPageView>("get_monitor_page", id),
  poll: (id: string) => call<{ polled: boolean }>("poll_monitor", id),
  run_action: (id: string, action_id: string, args: Record<string, unknown>, label: string) => call<ActionReply>("run_action", id, action_id, args, label),
  toggle: (id: string, body: ToggleRequest) => call<ActionReply>("run_toggle", id, body.action_id, body.args ?? {}, body.wanted, body.label, body.row_key ?? null),
  cancel: (id: string) => call<ActionReply>("cancel_job", id),
  start_job: (id: string, action_id: string, label: string) => call<ActionReply>("start_job", id, action_id, label),
  job_log: (id: string, job_id: number, after: number) => call<JobLog>("get_job_log", id, job_id, after),
  watch_job: (id: string, job_id: number) => call<{ lease: string | null }>("watch_job", id, job_id),
  renew_watch: (lease: string) => call<{ ok: boolean }>("renew_job_watch", lease),
  end_watch: (lease: string) => call<{ ok: boolean }>("end_job_watch", lease),
  open_child: (id: string, child_id: string, open: boolean) => call<{ open: boolean }>("set_child_open", id, child_id, open),
  mute: (id: string, muted: boolean) => call<{ message: string }>("set_muted", id, muted),
  events: (filter: { level: string; target: string; search: string }) => call<EventRow[]>("list_events", filter.level || null, filter.target || null, filter.search || null, 500),
  schedules: () => call<ScheduleRow[]>("list_schedules"),
  logs: () => call<LogsView>("list_journal_monitors"),
  search_logs: (body: { monitor_ids: string[] | null; since: string; priority: number; unit: string; text: string; limit: number }) =>
    call<{ rows: EntryRow[]; summary: string }>("search_logs", body.monitor_ids ?? [], body.since, body.priority, body.unit, body.text, body.limit),
  notifications: () => call<NotificationsView>("get_notifications"),
  send_test: (channel_id: string) => call<{ sent: boolean }>("send_test_notification", channel_id),
  log_levels: () => call<{ levels: Record<string, string>; loggers: string[] }>("list_log_levels"),
  set_log_level: (logger: string, level: string | null) => call<{ levels: Record<string, string> }>("set_log_level", logger, level),
  reload: () => call<{ ok: boolean; summary: string; restart_required?: string[] }>("reload_config"),
};
