// The overview's dashboards: monitors by status and by type as ready-made cards whose clicks filter the monitor table,
// and every monitor as rows a chart card measures, with those two cards as the dashboard they start with.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createContext, useContext, type ReactNode } from "react";
import type { Dashboard, DataRow, DataSet } from "@x-tech-laboratories/x-app/dashboard";
import type { PageDashboard } from "@x-tech-laboratories/x-app/app/web/page_dashboards";
import { Donut, Treemap } from "@x-tech-laboratories/x-app/web/react/charts";
import type { ReadyCardKind } from "@x-tech-laboratories/x-app/web/react/dashboard";

import { calls, type MonitorRow, type OverviewView } from "../api.ts";
import { status_color, StatusDot } from "../ui.tsx";

// ── The overview shown ───────────────────────────────────────────────────────

export const STATUS_ORDER = ["online", "info", "failed", "warning", "unavailable"] as const;

export interface ChartFilter {
  field: "status" | "type" | null;
  value: string | null;
}

// The overview the page shows and its table's filter, which its ready-made cards draw and set; none outside the page.
export const OverviewShown = createContext<{ view: OverviewView; filter: ChartFilter; on_filter: (field: "status" | "type", value: string) => void } | null>(null);

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function OverviewCard({ draw }: { draw: (shown: NonNullable<React.ContextType<typeof OverviewShown>>) => ReactNode }) {
  const shown = useContext(OverviewShown);
  return shown ? <>{draw(shown)}</> : <p className="muted">Shown on All Monitors.</p>;
}

// ── Ready-made cards ─────────────────────────────────────────────────────────

export const overview_ready_cards: ReadyCardKind[] = [
  {
    name: "status",
    label: "Monitors by status",
    render: () => (
      <OverviewCard
        draw={({ view, filter, on_filter }) => (
          <>
            <Donut
              title="Monitors by status"
              center={String(view.monitor_count)}
              center_label="monitors"
              message="No monitors yet."
              parts={STATUS_ORDER.map((name) => ({ label: capitalize(name), value: view.status_counts[name] ?? 0, color: status_color(name) }))}
            />
            <div className="button-row" role="group" aria-label="Filter by status">
              {STATUS_ORDER.map((name) => (
                <button key={name} type="button" className="flat" aria-pressed={filter.field === "status" && filter.value === name} onClick={() => on_filter("status", name)}>
                  <StatusDot state={name} />{capitalize(name)} {view.status_counts[name] ?? 0}
                </button>
              ))}
            </div>
          </>
        )}
      />
    ),
  },
  {
    name: "type",
    label: "Monitors by type",
    render: () => (
      <OverviewCard
        draw={({ view, filter, on_filter }) => (
          <Treemap
            label="Monitors by type"
            selected={filter.field === "type" ? filter.value?.toUpperCase() ?? null : null}
            tiles={view.type_tiles.map((tile) => ({ name: tile.name, value: tile.value, color: status_color(tile.status), title: `${tile.name}: ${tile.value} monitor${tile.value === 1 ? "" : "s"} — ${tile.breakdown}` }))}
            on_select={(tile) => on_filter("type", tile.name)}
          />
        )}
      />
    ),
  },
];

// ── Data set ─────────────────────────────────────────────────────────────────

export const monitors_set: DataSet = {
  id: "monitors",
  label: "Monitors",
  fields: [
    { id: "name", label: "Monitor", kind: "text" },
    { id: "type", label: "Type", kind: "text" },
    { id: "host", label: "Host", kind: "text" },
    { id: "status", label: "Status", kind: "text", order: STATUS_ORDER.map(capitalize), colors: Object.fromEntries(STATUS_ORDER.map((name) => [capitalize(name), status_color(name)])) },
  ],
};

// A monitor as a row, its status named as the status chart names it.
export function monitor_row(row: MonitorRow): DataRow {
  return { name: row.name, type: row.type, host: row.host, status: capitalize(row.status_key) };
}

// ── Dashboard ────────────────────────────────────────────────────────────────

export function overview_dashboard(): Dashboard {
  return {
    id: "overview",
    name: "Monitors",
    cards: overview_ready_cards.map((kind) => ({ id: kind.name, kind: "ready" as const, name: kind.name })),
    places: [
      { id: "status", x: 0, y: 0, w: 6, h: 7 },
      { id: "type", x: 6, y: 0, w: 6, h: 7 },
    ],
  };
}

export const overview_page_dashboard: PageDashboard = {
  data_sources: [{ ...monitors_set, load: async () => (await calls.overview()).monitors.map(monitor_row) }],
  ready_cards: overview_ready_cards,
  initial: overview_dashboard,
  place: "inline",
};
