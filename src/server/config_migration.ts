// An older config.yaml in the base app's config form: the database as a path beside its backups folder, the auth
// block's tokens and session lengths at the top, and the theme block as a pinned scheme and Halon token colours. Every
// other section, the monitors among them, is kept as it was.

// ── Imports ──────────────────────────────────────────────────────────────────

import { dirname, join } from "node:path";

// ── Theme ────────────────────────────────────────────────────────────────────

// The theme block's keys from before Halon, by the token each sets.
export const THEME_TOKENS: Record<string, string> = {
  primary: "accent",
  background: "surface-default",
  background_muted: "surface-root",
  text: "text-body",
  text_muted: "text-secondary",
  status_online: "status-success",
  status_info: "status-info",
  status_warning: "status-warning-text",
  status_failed: "status-danger",
  status_unavailable: "text-tertiary",
  status_offline: "text-tertiary",
};

function migrate_theme(theme: Record<string, unknown>, notes: string[]): Record<string, unknown> {
  const colors: Record<string, string> = {};
  let scheme: string | null = null;
  for (const [key, value] of Object.entries(theme)) {
    if (key === "scheme") scheme = value === "auto" ? "system" : String(value);
    else if (THEME_TOKENS[key]) colors[THEME_TOKENS[key]] = String(value);
    else notes.push(`theme.${key} has no Halon token and was left out`);
  }
  return { ...(scheme ? { scheme } : {}), ...(Object.keys(colors).length > 0 ? { colors } : {}) };
}

// ── Config ───────────────────────────────────────────────────────────────────

const is_mapping = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export interface MigratedConfig {
  config: Record<string, unknown>;
  // What the new form leaves out or the reader must do by hand.
  notes: string[];
}

// The config at config_path in the new form; a config already in it comes back as it was.
export function migrate_config(old: Record<string, unknown>, config_path: string): MigratedConfig {
  const notes: string[] = [];
  const { database, auth, theme, ...rest } = old;
  if (typeof database === "string") return { config: old, notes: ["the config is already in the new form"] };

  const database_settings = is_mapping(database) ? database : {};
  const path = String(database_settings.path ?? "x-monitor.db");
  const config: Record<string, unknown> = { database: path, backups_folder: join(dirname(path), "backups"), ...rest };
  if (database_settings.write_batch_seconds !== undefined) config.write_batch_seconds = database_settings.write_batch_seconds;
  config.plugins_folder = join(dirname(config_path), "plugins");

  const auth_settings = is_mapping(auth) ? auth : {};
  if (auth_settings.tokens !== undefined) config.tokens = auth_settings.tokens;
  if (auth_settings.session_hours !== undefined) config.session_seconds = Number(auth_settings.session_hours) * 3600;
  if (auth_settings.remember_days !== undefined) config.remembered_seconds = Number(auth_settings.remember_days) * 86400;
  if (auth_settings.username !== undefined || auth_settings.password !== undefined || auth_settings.password_file !== undefined) {
    notes.push("auth.username and its password are no longer read: set the owner's password in X_MONITOR_PASSWORD_HASH_FILE with `x-monitor-hash-password <file>`");
  }
  if (auth_settings.session_secret !== undefined || auth_settings.session_secret_file !== undefined) notes.push("auth.session_secret is no longer used and was left out");

  if (is_mapping(theme)) {
    const migrated = migrate_theme(theme, notes);
    if (Object.keys(migrated).length > 0) config.theme = migrated;
  }
  return { config, notes };
}
