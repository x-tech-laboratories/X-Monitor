// @vitest-environment jsdom
// Settings as the base app draws it with X-Monitor's own sections and the page's plugin host.

import "@x-tech-laboratories/x-app/web/react/test_stubs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PageApi } from "@x-tech-laboratories/x-app/app/protocol";
import { AppView } from "@x-tech-laboratories/x-app/app/web/app_page";
import { start_page_plugins } from "@x-tech-laboratories/x-app/app/web/folder_plugins";
import { page, set_page_api } from "@x-tech-laboratories/x-app/app/web/page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../../src/app.ts";
import { plugin_host } from "../../src/web/plugins.ts";
import { monitor_settings } from "../../src/web/views/side_views.tsx";

// ── Setup ────────────────────────────────────────────────────────────────────

const pages = [{ id: "overview", label: "All Monitors", view: () => null }];

beforeEach(() => {
  const calls = { get_settings: vi.fn(async () => ({})), set_setting: vi.fn(async () => undefined) };
  const installs = {
    list_added_plugins: vi.fn(async () => [{ id: "x-monitor.clock", name: "Clock", version: "1.0.0" }]),
    add_plugin_file: vi.fn(async () => undefined),
    add_plugin_from_url: vi.fn(async () => undefined),
    remove_added_plugin: vi.fn(async () => undefined),
  };
  set_page_api({
    host: "desktop", calls: calls as unknown as PageApi["calls"], tables: { plugin_installs: installs as unknown as NonNullable<PageApi["tables"]>[string] },
    device: null, backups: null, on_change: () => () => {},
  });
});

afterEach(() => {
  cleanup();
  location.hash = "";
});

// ── Plugins ──────────────────────────────────────────────────────────────────

describe("the Plugins section of Settings", () => {
  it("lists the page's plugins beside Add plugin…, and keeps in this browser which are off", async () => {
    await start_page_plugins(plugin_host, page());
    location.hash = "#/plugins";
    render(<AppView pages={{ app, pages, general_settings: monitor_settings, plugins: { host: plugin_host } }} />);

    const table = await screen.findByRole("table", { name: "Plugins" });
    expect(within(table).getByText("Clock")).toBeTruthy();
    expect(screen.getAllByRole("heading", { name: "Plugins" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Add plugin…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show channels…" })).toBeTruthy();

    fireEvent.click(within(table).getByRole("switch", { name: "Turn Clock on" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem("x-monitor.plugins")!)).toMatchObject({ "x-monitor.clock": { enabled: false } }));
  });
});
