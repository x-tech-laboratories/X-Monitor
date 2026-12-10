// @vitest-environment jsdom
import "@x-tech-laboratories/x-app/web/react/test_stubs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PageDashboardsProvider, PageDashboardsView } from "@x-tech-laboratories/x-app/app/web/page_dashboards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { calls, type OverviewView, type TreeNode } from "../../src/web/api.ts";
import { LogSearch, LogsView, grouped_rows } from "../../src/web/views/logs.tsx";
import { backup_day_cell, filtered_monitors, next_chart_filter, OverviewPage } from "../../src/web/views/overview.tsx";
import { monitor_row, overview_page_dashboard } from "../../src/web/views/overview_dashboard.tsx";
import { SchedulesTable } from "../../src/web/views/side_views.tsx";
import { branch_ids, expanded_after, failed_branch_ids, MonitorTree, tree_items } from "../../src/web/views/sidebar.tsx";
import { Hosted } from "./page_fixtures.tsx";

vi.mock("../../src/web/api.ts", async (original) => {
  const actual = await original<typeof import("../../src/web/api.ts")>();
  return { ...actual, calls: Object.fromEntries(Object.keys(actual.calls).map((name) => [name, vi.fn()])) };
});

const mocked = calls as unknown as Record<keyof typeof calls, ReturnType<typeof vi.fn>>;

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

// ── Overview ─────────────────────────────────────────────────────────────────

const OVERVIEW: OverviewView = {
  monitor_count: 2,
  lede: "2 monitors",
  fleet: {
    hosts: [{ id: "orbit", name: "Orbit", state: "failed", caption: "2 monitors · 1 failed", counts: { online: 1, failed: 1 } }],
    reachability: [{ id: "orbit-up", host: "Orbit", name: "Availability", metric: "up", states: ["online", "failed"], share_text: "50.0% up" }],
    deploys: null,
    findings: null,
    backups: null,
  },
  status_counts: { online: 1, info: 0, failed: 1, warning: 0, unavailable: 0 },
  type_tiles: [{ name: "CPU", value: 1, status: "failed", breakdown: "1 failed" }, { name: "UPTIME", value: 1, status: "online", breakdown: "1 online" }],
  monitors: [
    { id: "orbit-cpu", name: "CPU", type: "CPU", host: "orbit", status: "Failed", status_key: "failed", status_badge: "bad" },
    { id: "orbit-up", name: "Availability", type: "UPTIME", host: "orbit", status: "Online", status_key: "online", status_badge: "good" },
  ],
  recent_metrics: [{ timestamp: "2026-10-21 22:35:13", target: "orbit", plugin_id: "orbit-cpu", metric_name: "cpu_pct", value: "27.26" }],
  recent_events: [{ timestamp: "2026-10-21 22:35:13", level: "ERROR", target: "orbit", message: "disk full" }],
};

// The overview with its dashboards drawn where the page places them, as the base app draws it.
function WithDashboards({ view }: { view: OverviewView }) {
  mocked.overview.mockResolvedValue(view);
  const dashboards = <PageDashboardsView app_id="x-monitor" page_id="overview" dashboard={overview_page_dashboard} client={null} />;
  return <Hosted><PageDashboardsProvider dashboards={dashboards}><OverviewPage view={view} /></PageDashboardsProvider></Hosted>;
}

describe("the overview", () => {
  it("narrows the monitor table to a clicked status and clears on a second click", () => {
    expect(next_chart_filter(next_chart_filter({ field: null, value: null }, "status", "Failed"), "status", "Failed")).toEqual({ field: null, value: null });
    expect(filtered_monitors(OVERVIEW.monitors, { field: "type", value: "uptime" }).map((row) => row.id)).toEqual(["orbit-up"]);
  });

  it("shows the hosts, strips, charts, monitors and recent activity", () => {
    render(<Hosted><OverviewPage view={OVERVIEW} /></Hosted>);
    expect(screen.getByRole("heading", { name: "All Monitors" })).toBeTruthy();
    expect(screen.getByText("2 monitors · 1 failed")).toBeTruthy();
    expect(screen.getByText("50.0% up")).toBeTruthy();
    expect(screen.getByRole("link", { name: "CPU" })).toBeTruthy();
    expect(screen.getByText("disk full")).toBeTruthy();
  });

  it("draws each X-Backups repository's backup age and its days", () => {
    const backups = {
      meters: [{ id: "vault/home", monitor_id: "vault", label: "home · on orbit", value_text: "20.0h ago", percent: 41, state: "warning", marks: [25, 50], title: "Max age 24.0h" }],
      days: ["2026-12-08", "2026-12-09"],
      calendar: [{ id: "vault/home", monitor_id: "vault", label: "home · on orbit", days: [
        { day: "2026-12-08", archives: 0, failed_backups: 1, state: "fail" as const }, { day: "2026-12-09", archives: 2, failed_backups: 0, state: "pass" as const },
      ] }],
    };
    render(<Hosted><OverviewPage view={{ ...OVERVIEW, fleet: { ...OVERVIEW.fleet!, backups } }} /></Hosted>);

    expect(screen.getByText("20.0h ago")).toBeTruthy();
    expect(screen.getByText("Last 2 days")).toBeTruthy();
    expect(screen.getByLabelText(/: 1 failed backup$/).className).toBe("cell cell-fail");
    expect(screen.getByLabelText(/: 2 archives$/).className).toBe("cell cell-pass");
    expect(backup_day_cell({ day: "2026-12-09", archives: 1, failed_backups: 1, state: "warn" })).toEqual({ state: "warn", title: "1 archive, 1 failed backup" });
  });

  it("starts its dashboards with the status and type cards, which filter the table by a status button and by a type tile", async () => {
    render(<WithDashboards view={OVERVIEW} />);
    expect(await screen.findByRole("button", { name: "Monitors" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Online 1/ }));
    expect(screen.queryByRole("link", { name: "CPU" })).toBeNull();
    expect(screen.getByText(/Showing: ONLINE/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    fireEvent.click(screen.getByRole("button", { name: /^CPU/ }));
    expect(screen.queryByRole("link", { name: "Availability" })).toBeNull();
  });
});

describe("the overview's monitors", () => {
  it("are rows named as the status chart names them", () => {
    expect(monitor_row(OVERVIEW.monitors[0]!)).toEqual({ name: "CPU", type: "CPU", host: "orbit", status: "Failed" });
  });
});

// ── Sidebar ──────────────────────────────────────────────────────────────────

const NODES: TreeNode[] = [
  { id: "a", monitor: "a", label: "A", state: "failed", children: [{ id: "a/a-cpu", monitor: "a-cpu", label: "A-Cpu", state: "failed" }] },
  { id: "compute", monitor: "compute", label: "Compute", state: "online", children: [{ id: "compute/a-cpu", monitor: "a-cpu", label: "Host A", state: "failed" }] },
];

describe("the monitor tree", () => {
  it("flattens its nodes under their parents' keys", () => {
    expect(tree_items(NODES).map((item) => [item.id, item.parent_id])).toEqual([["a", null], ["a/a-cpu", "a"], ["compute", null], ["compute/a-cpu", "compute"]]);
    expect(branch_ids(NODES)).toEqual(["a", "compute"]);
    expect(failed_branch_ids(NODES)).toEqual(["a", "compute"]);
  });

  it("shuts a newly opened branch's siblings in accordion mode", () => {
    const items = tree_items(NODES);
    expect(expanded_after(items, ["a"], ["a", "compute"], true)).toEqual(["compute"]);
    expect(expanded_after(items, ["a"], ["a", "compute"], false)).toEqual(["a", "compute"]);
  });

  it("shows each place's label and keeps its open branches", () => {
    const saved = vi.fn();
    render(<MonitorTree nodes={NODES} settings={{ drawer_width: 248, expanded: [], accordion: false }} monitor_id={null} on_settings={saved} />);
    expect(screen.getByText("A")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getByText("Host A")).toBeTruthy();
    expect(saved).toHaveBeenCalledWith({ expanded: ["a", "compute"] });
  });

  it("folds every place open under one Monitors row, as a page's items do, with no other row at the top", () => {
    render(<MonitorTree nodes={NODES} settings={{ drawer_width: 248, expanded: [], accordion: false }} monitor_id={null} on_settings={vi.fn()} />);
    const tree = screen.getByRole("tree", { name: "Monitors" });
    const top = [...tree.children].map((row) => row.getAttribute("data-id"));
    expect(top).toEqual(["monitors"]);
    expect(within(tree.querySelector('[data-id="monitors"]')!).getByRole("group", { name: "Fold the tree" })).toBeTruthy();
    expect(screen.getByText("A")).toBeTruthy();
  });

  it("works its tools without folding the Monitors row, and folds that row from its toggle", () => {
    render(<MonitorTree nodes={NODES} settings={{ drawer_width: 248, expanded: [], accordion: false }} monitor_id={null} on_settings={vi.fn()} />);
    const section = screen.getByRole("tree", { name: "Monitors" }).querySelector('[data-id="monitors"]')!;
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(section.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(section.querySelector("button.tree-toggle")!);
    expect(section.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(section.getAttribute("aria-expanded")).toBe("true");
  });

  it("joins its fold tools into one group of icon buttons, accordion mode pressed while on", () => {
    const saved = vi.fn();
    render(<MonitorTree nodes={NODES} settings={{ drawer_width: 248, expanded: [], accordion: false }} monitor_id={null} on_settings={saved} />);
    const group = screen.getByRole("group", { name: "Fold the tree" });
    expect(group.querySelectorAll("button svg")).toHaveLength(4);
    expect(group.textContent).toBe("");
    const accordion = screen.getByRole("button", { name: "Accordion mode" });
    expect(accordion.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(accordion);
    expect(accordion.getAttribute("aria-pressed")).toBe("true");
    expect(saved).toHaveBeenCalledWith({ accordion: true });
  });
});

// ── Schedules ────────────────────────────────────────────────────────────────

describe("the schedules table", () => {
  it("lists each schedule with its outcome and links to its monitor", () => {
    render(<SchedulesTable rows={[{ id: "borg:0", monitor_id: "borg", monitor: "Hearth › On Disk", action: "Run Backup", cron: "0 */3 * * *", next: "Thu 22 Oct 21:00", last: "Thu 22 Oct 18:00", outcome: "Failed", outcome_badge: "bad", message: "failed" }]} />);
    expect(screen.getByRole("link", { name: "Hearth › On Disk" }).getAttribute("href")).toBe("#/monitor/borg");
    expect(screen.getByText("Failed")).toBeTruthy();
  });
});

// ── Logs ─────────────────────────────────────────────────────────────────────

describe("the log search", () => {
  it("searches every host and lists the entries", async () => {
    mocked.search_logs.mockResolvedValue({
      rows: [
        { key: "h:1", monitor_id: "h", epoch: 20, time: "t2", host: "hearth", unit: "nginx.service", priority: 3, priority_name: "err", priority_badge: "bad", message: "disk full" },
        { key: "r:1", monitor_id: "r", epoch: 10, time: "t1", host: "ridge", unit: "nginx.service", priority: 6, priority_name: "info", priority_badge: "", message: "started" },
      ],
      summary: "2 entries from 2 hosts",
    });
    render(<LogSearch monitors={[{ id: "h", target: "hearth" }, { id: "r", target: "ridge" }]} show_host default_limit={500} />);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("2 entries from 2 hosts")).toBeTruthy();
    expect(screen.getByText("disk full")).toBeTruthy();
    expect(mocked.search_logs).toHaveBeenCalledWith({ monitor_ids: ["h", "r"], since: "1h", priority: 6, unit: "", text: "", limit: 500 });
  });

  it("asks for a host when none is ticked", async () => {
    render(<LogSearch monitors={[{ id: "h", target: "hearth" }, { id: "r", target: "ridge" }]} show_host default_limit={500} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "hearth" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "ridge" }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Pick at least one host")).toBeTruthy();
    expect(mocked.search_logs).not.toHaveBeenCalled();
  });

  it("groups entries under one row per value", () => {
    const rows = [
      { key: "1", monitor_id: "h", epoch: 3, time: "", host: "h", unit: "nginx", priority: 6, priority_name: "info", priority_badge: "", message: "a" },
      { key: "2", monitor_id: "h", epoch: 2, time: "", host: "h", unit: "sshd", priority: 3, priority_name: "err", priority_badge: "bad", message: "b" },
    ];
    expect(grouped_rows(rows, "priority").filter((row) => row.parent === null).map((row) => row.group)).toEqual(["err (1)", "info (1)"]);
  });

  it("says when there is nothing to search", async () => {
    mocked.logs.mockResolvedValue({ monitors: [], default_limit: 500 });
    render(<LogsView />);
    await waitFor(() => expect(screen.getByText("No journal monitors.")).toBeTruthy());
    expect(screen.getByText(/Add a monitor of type "journal"/)).toBeTruthy();
  });

  it("shows X-App's empty state, not an empty table, until a search finds entries", () => {
    render(<LogSearch monitors={[{ id: "j1", target: "hearth.lan" }, { id: "j2", target: "orbit.lan" }] as never} show_host default_limit={500} />);
    expect(screen.getByRole("status").textContent).toContain("Pick filters and press Search");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Hosts").className).toBe("field-label");
  });
});

describe("empty lists", () => {
  it("say there are no scheduled actions instead of drawing an empty table", () => {
    render(<SchedulesTable rows={[]} />);
    expect(screen.getByText("No scheduled actions.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
