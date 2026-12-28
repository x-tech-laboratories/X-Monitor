// The page's plugin host, which X-App fills from /api/plugins, starts and shows in Settings: each plugin's on or off and
// its settings are kept in this browser.

import { create_plugin_host, json_plugin_storage, type PluginHost } from "@x-tech-laboratories/x-app/plugins";

import { app } from "../app.ts";

const STORAGE_KEY = "x-monitor.plugins";

function browser_storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const storage = browser_storage();

export const plugin_host: PluginHost = create_plugin_host({
  app: { id: app.id, version: app.version },
  kinds: [...app.plugin_kinds],
  storage: storage ? json_plugin_storage({ get: () => storage.getItem(STORAGE_KEY), set: (text) => storage.setItem(STORAGE_KEY, text) }) : undefined,
  on_error: (plugin_id, error) => console.warn(`plugin ${plugin_id}:`, error),
});
