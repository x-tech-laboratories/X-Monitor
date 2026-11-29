// The page on the base app: X-Monitor's views as its pages, the monitor tree under the sidebar's rows, the
// Notifications and System tools in the header, its own Settings sections, and the engine's changes and the page's
// plugins followed once signed in.

import "./app.css";
import { render_app } from "@x-tech-laboratories/x-app/app/web/app_page";
import type { AppChrome, AppPage } from "@x-tech-laboratories/x-app/app/web/app_page";
import { use_resource } from "@x-tech-laboratories/x-app/web/react/states";
import { useEffect } from "react";

import { app } from "../app.ts";
import { calls, follow_monitor_changes, live, type SidebarSettings } from "./api.ts";
import { plugin_host, start_plugins } from "./plugins.ts";
import { LogsView } from "./views/logs.tsx";
import { MonitorView } from "./views/monitor.tsx";
import { OverviewView } from "./views/overview.tsx";
import { EventsView, monitor_settings, open_notifications, SchedulesView, SystemMenu } from "./views/side_views.tsx";
import { MonitorTree } from "./views/sidebar.tsx";

// ── Pages ────────────────────────────────────────────────────────────────────

// The views in the sidebar, in its order, and a monitor's own page, reached from the tree.
export const pages: AppPage[] = [
  { id: "overview", label: "All Monitors", view: () => <OverviewView /> },
  { id: "events", label: "Events", view: () => <EventsView /> },
  { id: "schedules", label: "Schedules", view: () => <SchedulesView /> },
  { id: "logs", label: "Logs", view: () => <LogsView /> },
  { id: "monitor", label: "Monitor", in_sidebar: false, view: ([id = ""]) => <MonitorView id={id} /> },
];

// ── Chrome ───────────────────────────────────────────────────────────────────

// Keeps the sidebar settings the page changed, each under its own UI setting.
function save_sidebar_settings(changes_made: Partial<SidebarSettings>): void {
  const keep = (key: string, value: string) => void calls.save_ui_setting(key, value).catch(() => undefined);
  if (changes_made.drawer_width !== undefined) keep("drawer_width", String(Math.trunc(changes_made.drawer_width)));
  if (changes_made.expanded !== undefined) keep("tree_expanded", JSON.stringify(changes_made.expanded));
  if (changes_made.accordion !== undefined) keep("tree_accordion", changes_made.accordion ? "1" : "");
}

// The monitor tree, the header's tools and the sidebar's kept width, around every page once signed in.
export function use_monitor_chrome(parts: readonly string[]): AppChrome {
  const sidebar = use_resource(() => calls.sidebar(), [], live);
  // The engine's changes and the page's plugins are followed for as long as the page is open.
  useEffect(() => {
    const stop = follow_monitor_changes();
    void start_plugins();
    return stop;
  }, []);
  const monitor_id = parts[0] === "monitor" ? (parts[1] ?? null) : null;
  return {
    sidebar: sidebar.data && <MonitorTree nodes={sidebar.data.nodes} settings={sidebar.data.settings} monitor_id={monitor_id} on_settings={save_sidebar_settings} />,
    tools: <><button type="button" onClick={open_notifications}>Notifications</button><SystemMenu /></>,
    sidebar_width: {
      default_width: sidebar.data?.settings.drawer_width ?? 248, min: 200, max: 600,
      on_change: (width, done) => {
        if (done) save_sidebar_settings({ drawer_width: width });
      },
    },
  };
}

// ── Start ────────────────────────────────────────────────────────────────────

// What each role may do, where an admin picks a user's role.
const role_text = {
  viewer: "Reads everything; changes nothing but its own view.",
  operator: "Also polls monitors, runs their actions and reloads the config.",
  admin: "Also manages users, tokens and the backups.",
};

void render_app({ app, pages, use_chrome: use_monitor_chrome, general_settings: () => monitor_settings(plugin_host), role_text });
