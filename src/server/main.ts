// The x-monitor command: X-Monitor's server on the base app, its engine started by the services on the config the
// base reads. `x-monitor token new <name> --scope <scope>` instead mints an API token for the config's tokens, and
// `x-monitor config migrate <config.yaml>` writes an older config in the current form; both exit without serving.

// ── Imports ──────────────────────────────────────────────────────────────────

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { run_server } from "@x-tech-laboratories/x-app/app/server";
import { new_declared_token, token_hash } from "@x-tech-laboratories/x-app/server/declared_tokens";
import { parse as parse_yaml } from "yaml";

import { app } from "../app.ts";
import { migrate_config } from "./config_migration.ts";
import { monitor_routes } from "./routes.ts";
import { monitor_services, type MonitorServicesOptions } from "./services.ts";
import { SCOPES, TOKEN_PREFIX } from "./tokens.ts";

// ── Commands ─────────────────────────────────────────────────────────────────

const token_usage = `usage: x-monitor token new <name> --scope {${SCOPES.join(",")}} [--monitor ID ...]

Mint a token and print the config entry for it.

  <name>          who the token is for, shown in the audit log
  --scope         what the token may do
  --monitor ID    limit a push token to this monitor id; repeat for more (default: every push monitor)`;

const config_usage = `usage: x-monitor config migrate <config.yaml>

Print an older config.yaml in the current JSON form, and what to do by hand on stderr.`;

// Thrown for a usage mistake, with the exit code argparse gives one.
export class UsageError extends Error {
  readonly code = 2;
}

// The config entry for a minted token, as it goes into the config's tokens list.
export function token_entry(name: string, scope: string, monitors: string[] | null, token: string): Record<string, unknown> {
  return { name, scope, token_hash: token_hash(token), ...(monitors && monitors.length > 0 ? { monitors } : {}) };
}

// Runs `x-monitor token ...`; prints a new token once, with the entry to configure.
export function token_command(argv: string[], print: (text: string) => void = (text) => console.log(text)): number {
  const { values, positionals } = (() => {
    try {
      return parseArgs({ args: argv, allowPositionals: true, options: { scope: { type: "string" }, monitor: { type: "string", multiple: true }, help: { type: "boolean", short: "h" } } });
    } catch (error) {
      throw new UsageError(`${(error as Error).message}\n\n${token_usage}`);
    }
  })();
  if (values.help) {
    print(token_usage);
    return 0;
  }
  const [action, name, ...rest] = positionals;
  if (action !== "new" || !name || rest.length > 0) throw new UsageError(token_usage);
  if (!values.scope || !(SCOPES as readonly string[]).includes(values.scope)) throw new UsageError(`--scope must be one of ${SCOPES.join(", ")}\n\n${token_usage}`);
  const monitors = values.monitor ?? [];
  if (monitors.length > 0 && values.scope !== "push") throw new UsageError(`--monitor only applies to --scope push\n\n${token_usage}`);
  const token = new_declared_token(TOKEN_PREFIX);
  print(`Token for ${name} (shown once; X-Monitor keeps only its hash):\n\n  ${token}\n`);
  print("Add this entry to the config's tokens list:\n");
  print(JSON.stringify(token_entry(name, values.scope, monitors, token), null, 2));
  return 0;
}

// Runs `x-monitor config migrate <file>`.
export function config_command(argv: string[], print: (text: string) => void = (text) => console.log(text), warn: (text: string) => void = (text) => console.error(text)): number {
  const [action, file, ...rest] = argv;
  if (action !== "migrate" || !file || rest.length > 0) throw new UsageError(config_usage);
  const old = parse_yaml(readFileSync(file, "utf8")) as Record<string, unknown> | null;
  const { config, notes } = migrate_config(old ?? {}, file);
  print(JSON.stringify(config, null, 2));
  for (const note of notes) warn(`note: ${note}`);
  return 0;
}

// ── Entry ────────────────────────────────────────────────────────────────────

export async function main(argv: string[] = process.argv.slice(2), options: MonitorServicesOptions = {}): Promise<number> {
  const command = { token: token_command, config: config_command }[argv[0] ?? ""];
  if (command) {
    try {
      return command(argv.slice(1));
    } catch (error) {
      if (error instanceof UsageError) {
        console.error(error.message);
        return error.code;
      }
      throw error;
    }
  }
  await run_server(app, { web_folder: new URL("../../out/web", import.meta.url), argv, services: monitor_services(options), routes: monitor_routes() });
  return 0;
}

if (import.meta.main) {
  const code = await main();
  if (code !== 0) process.exitCode = code;
}
