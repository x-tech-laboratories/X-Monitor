# Configuration

Every monitor type and its keys are in the [plugin reference](plugins.md); agents are in the [agent guide](agent.md).

X-Monitor reads one JSON config file, the X-App base app's server config with X-Monitor's own keys beside the base's:
the database and its backups, sign-in, and the hierarchy of your infrastructure. The config is the **source of truth**
for infrastructure definitions; SQLite holds the runtime state. `X_MONITOR_CONFIG` names the file, and
`config.example.json` is a working one.

```json
{
  "database": "/var/lib/x-monitor/x-monitor.db",
  "backups_folder": "/var/lib/x-monitor/backups",
  "plugins": [
    {
      "name": "Internal Network",
      "type": "group",
      "children": [
        { "name": "Core Gateway", "id": "gateway-ping", "type": "uptime", "target_host": "192.168.1.1", "interval": 30 }
      ]
    },
    {
      "name": "Web Servers",
      "type": "group",
      "children": [
        { "name": "Nginx Service", "type": "systemd_service", "service_name": "nginx.service", "ssh_config": { "host": "web-01.example.com", "username": "x-monitor" } }
      ]
    }
  ]
}
```

A monitor's `id` names it in addresses such as `/#/monitor/{id}` and `/api/monitors/{id}`, so keep it to letters,
digits, `-`, `_` and `.`; a `/` in an id cannot reach the server, which, as every X-App server does, refuses a path
that escapes a slash.

The base app's keys are:

| Key | Holds |
|-----|-------|
| `database` | The state database's path |
| `backups_folder` | Where its backups go |
| `plugins_folder` | A folder of [page plugins](#page-plugins), each in a subfolder; `plugins/` beside the database unless set |
| `session_seconds`, `remembered_seconds` | How long a sign-in lasts, and one with "Keep me signed in" |
| `tokens` | [API tokens](#api-tokens) for scripts and scrapers |
| `theme` | A [look every browser shows](theme.md): `{ "scheme": "dark", "colors": { "accent": "#7c3aed" } }` |

X-Monitor's own keys are `plugins` (the monitors), `agents`, `notifications`, `exporters`, `logging`, `memory`,
`ssh_defaults`, `plugin_paths` and `write_batch_seconds`, as the rest of this guide and the plugin reference describe.

### From an older config.yaml

X-Monitor before the base app read a YAML `config.yaml`. `x-monitor config migrate config.yaml > config.json` writes
it in the current form, and says on stderr what to do by hand:

| Older | Now |
|-------|-----|
| `database.path` | `database`, with `backups_folder` beside it |
| `database.write_batch_seconds` | `write_batch_seconds` |
| `auth.tokens` | `tokens` |
| `auth.session_hours`, `auth.remember_days` | `session_seconds`, `remembered_seconds` |
| `auth.username` and its password | The owner's password in `X_MONITOR_PASSWORD_HASH_FILE` |
| `theme.scheme`, `theme.primary` and the other colours | `theme.scheme` and `theme.colors` by Halon token |

The NixOS module moves these by itself, so a configuration written for an older X-Monitor still evaluates.

## Links

Monitors form a graph rather than a strict tree. A monitor is **defined** once,
where its config nests it, and any other group can hold it too through a
**link**: an entry with `ref:` set to the monitor's id. A link may carry its own
`name`, which labels that one place; the monitor keeps a single id, status,
history and page however many groups hold it.

That lets one tree show the same monitors several ways, each under its own root:

```json
{
  "plugins": [
    {
      "name": "By host", "id": "by-host", "type": "group",
      "children": [
        { "name": "Hearth", "id": "hearth", "type": "group", "children": [{ "name": "Availability", "id": "hearth-up", "type": "uptime", "target_host": "hearth.lan" }] }
      ]
    },
    {
      "name": "By domain", "id": "by-domain", "type": "group",
      "children": [
        { "name": "Availability", "id": "availability", "type": "group", "children": [{ "ref": "hearth-up", "name": "Hearth" }] }
      ]
    }
  ]
}
```

A group's status is the worst of everything it holds, links included, unless
its `aggregate` setting says otherwise (`best`, or `{quorum: n}`). Any monitor,
not only a group, can hold `children`: its page shows them under its own, and
polling it polls them first. Muting a
group or covering it with a maintenance window reaches every monitor beneath
it, linked or defined, while `notify:` settings pass down only to the monitors a
group defines, so each monitor has one notification rule wherever it is shown.
A link must sit inside a group; one at the top level, one to an unknown id, or
one that would put a group inside itself is logged and ignored.

Every monitor type, its config keys, and its `ssh_config` / layout options are
documented in the [plugin reference](plugins.md). Agent declaration and
installation are covered in the [agent guide](agent.md). A plugin type of your own can live in a directory outside X-Monitor, named under `plugin_paths:` (see [out-of-tree plugins](plugins.md#out-of-tree-plugins)).

An SSH target that the config names only by host honours what the X-Monitor user's `~/.ssh/config` says of it, as
`ssh` does: its `HostName`, `User`, `Port` and `IdentityFile` fill in whatever the monitor's own `ssh_config` leaves
out.

## Signing in

An install of X-Monitor belongs to one person, its owner, and only the owner signs in; there are no other users or
roles. The owner's password comes from the accounts file named by `X_MONITOR_PASSWORD_HASH_FILE`, which the server
needs to start: `npm run hash-password <file>` (`x-monitor-hash-password` when installed) asks for the password and
writes it there, and `<name> <file>` also gives the name single sign-on or a trusted proxy knows the owner by. A file
with several lines, from an older X-Monitor, signs in with the first. Single sign-on is set up with the
`X_MONITOR_OIDC_*` variables. Upgrading an install that had several users keeps one of them, the one the accounts file
names first, as the owner, and removes the rest with their sessions and tokens.

Signing in opens a session kept in an accounts database beside the state database: with "Keep me signed in" unticked
it ends with the browser or after `session_seconds`, and ticked it lasts `remembered_seconds`. The owner can add a
second factor (an authenticator app), see their sessions and tokens and **Sign out** of them under **Your account**.

Without a session or a token, the API answers `401` instead of showing the sign-in page; HTTP Basic credentials are
not accepted. `/api/push/...` checks its own per-monitor or push token, and the agent socket checks the agent's key.

### API tokens

Rather than share the password with every scraper and script, give each client its own token. The owner makes one
under **Your account**, or a token can be declared in the config. Mint one to declare with:

```bash
x-monitor token new prometheus --scope read
```

It prints the token once and the entry to add to `tokens`. X-Monitor keeps only the token's SHA-256 hash:

```json
{
  "tokens": [
    { "name": "prometheus", "scope": "read", "token_hash": "sha256:…" },
    { "name": "ops-laptop", "scope": "control", "token_file": "/run/secrets/x_monitor_ops_token" },
    { "name": "backup-jobs", "scope": "push", "token_hash": "sha256:…", "monitors": ["nightly-backup", "weekly-backup"] }
  ]
}
```

A client sends `Authorization: Bearer <token>`. The scopes are:

| Scope | Acts as |
|-------|---------|
| `read` | Reads on `/api/...` and `/metrics`, and the calls that read over MCP; it changes nothing |
| `control` | Also poll now, run a monitor's action, send a test notification |
| `push` | `/api/push/{id}` for the monitors in `monitors`, or every push monitor when it is absent; it signs nothing else in, so it gets `401` anywhere else |

A token never opens the dashboard itself, which stays behind the sign-in page. A token with too little for a route gets
`403`, and an unknown one `401`. Each action taken with a token is written to the monitor's events and the log under
the token's name, so the audit trail shows which client acted. A config reload reads the declared tokens again, so
revoking one is deleting its entry. `token: "..."` in plain text also works, but logs a warning.

For Prometheus, set `authorization: {credentials_file: /run/secrets/x_monitor_scrape_token}` on the scrape job.

## While it runs

Editing the config takes effect while X-Monitor runs: the change is picked up within a few seconds, or at once with
`kill -HUP`, `POST /api/config/reload`, or **Reload config** in the dashboard's **System** menu. Unchanged monitors keep
running and keep their connections; added, removed and changed ones start, stop or restart; and a file that does not
load whole is refused, leaving the running config in place. The events feed records what each reload did, including
any setting (`database`, `backups_folder`, `plugins_folder`, `session_seconds`, `remembered_seconds`, `memory`,
`theme`, `write_batch_seconds`) that only takes effect on restart.

Logging verbosity can change while X-Monitor runs, for the whole process or one module: from the dashboard's **System** menu (**Log levels**), through `POST /api/log-levels` (see [integrations](integrations.md#runtime-control)), or, when the dashboard is unreachable, with `kill -USR1` (one step more verbose) and `kill -USR2` (one step quieter). `logging.level` and `logging.levels` in the config set the starting values.

## Running

```bash
X_MONITOR_CONFIG=config.json X_MONITOR_PASSWORD_HASH_FILE=password.hash x-monitor    # or npm start in a checkout
```

The server listens on port 8080; `--host` and `--port`, or `X_MONITOR_HOST` and `X_MONITOR_PORT`, change that, and
`--config` and `--password-hash-file` stand in for the variables. In a checkout, `npm run dev:server` runs it on
`config.example.json` and `dev-data/password.hash`, and restarts it on every change.

## State backups

The state database is backed up daily into `backups_folder`, keeping the last 14 by default. **Settings → Backups**
lists the backups, takes one now, changes the schedule, and restores or deletes one. A restore
backs up the current state first, then X-Monitor restarts on the restored database. The accounts are kept apart from
the state database, so a restore never changes who can sign in.

## Page plugins

Each subfolder of `plugins_folder` holding an X-App plugin with a `web` side adds to the page, and **Settings →
Plugins** turns each on or off, for the browser it is set in. **Add plugin…** there takes a plugin's `.zip` or web
address and unpacks it into that folder, or into `plugins/` beside the database when none is set. Folder plugins run with the page's full rights and are not sandboxed, so install only
plugins you trust.
