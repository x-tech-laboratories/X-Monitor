# Integrations

Beyond the dashboard, X-Monitor exposes its state to external tools. All of the following are served on the same port as the web UI.

## Events feed

An **Events** view in the sidebar shows a unified, filterable feed of every event X-Monitor has recorded across all monitors — status changes, threshold crossings, and collection errors — filterable by level, target host, and message text.

## REST API

JSON endpoints for consuming X-Monitor's state programmatically. A script sends a token as `Authorization: Bearer <token>` (see [API tokens](configuration.md#api-tokens)).

| Endpoint | Returns |
|----------|---------|
| `GET /api/health` | `{"status": "ok"}` |
| `GET /api/summary` | Monitors counted by status, leaving out plain groups, with `unhealthy` for everything not online or info |
| `GET /api/monitors` | All monitors with id, name, type, target, and current status |
| `GET /api/monitors/{id}` | A single monitor plus its latest metrics and the ids of its actions |
| `GET /api/metrics` | Latest value of every collected metric |

Recent events, filtered by level, target or text, are the `list_events` call below; `/api/events` is the page's
change stream.

And a few that act, the same things the dashboard's buttons do:

| Endpoint | Does |
|----------|------|
| `POST /api/monitors/{id}/poll` | Runs one collection cycle now (the **Poll Now** button) |
| `POST /api/monitors/{id}/actions/{action_id}` | Runs one of the monitor's header actions, e.g. `restart` |
| `POST /api/notifications/{channel_id}/test` | Sends a test notification through one channel |

Each action taken through the API is written to the monitor's events, naming the account or [API token](configuration.md#api-tokens) that asked for it.

```bash
curl -H "Authorization: Bearer $XMONITOR_TOKEN" http://localhost:8080/api/monitors
curl -X POST -H "Authorization: Bearer $XMONITOR_TOKEN" http://localhost:8080/api/monitor/list_events -H 'Content-Type: application/json' -d '{"level": "ERROR", "limit": 50}'
curl -X POST -H "Authorization: Bearer $XMONITOR_TOKEN" http://localhost:8080/api/monitors/web/poll
```

A push heartbeat goes to `/api/push/{id}`; see the [push monitor](plugins.md#push). A `value` that is not a number answers `422` with `{"error": ...}`.

### Every call by name, MCP and OpenAPI

Every call the dashboard makes is also served by name, each described once with its arguments, as the X-App base
app's `monitor` host table:

| Endpoint | Does |
|----------|------|
| `POST /api/monitor/{method}` | Runs one call, with its arguments as a JSON list in order or an object by name |
| `POST /api/call/{method}` | The base app's own calls, such as `get_settings` |
| `GET /api/openapi.json` | An OpenAPI 3.1 document of every call |
| `/api/mcp` | The same calls as MCP tools, for an AI assistant |

A call named `list_`, `get_` or `search_` only reads, so a viewer or a `read` token may make it, as may a viewer for
the calls that change only its own view; the rest need an operator. `list_monitors` and `get_overview` are the places
to start. Before X-Monitor moved onto X-App, the monitor calls were under `/api/call/`.

### Changes as they happen

`GET /api/events` is the base app's stream of server-sent events. Its `monitor_changes` events name the kinds of data
that changed (`status`, `metric`, `event`, `log`, `job`, `snapshot`, `setting`, `monitors`) and the monitors they belong
to. The first change goes out at once, and the rest within half a second are sent together.

### State backups

`POST /api/backups/{call}` (`list_backups`, `create_backup`, `restore_backup`, `remove_backup`,
`get_backup_schedule`, `set_backup_schedule`) lists, takes, restores and deletes backups of the state database and sets
their daily schedule, as **Settings** does, for an admin; see [state backups](configuration.md#state-backups).

### Runtime control

These change X-Monitor itself rather than read its state. They sit behind the same sign-in as every other route, and need an operator.

| Endpoint | Does |
|----------|------|
| `POST /api/config/reload` | Re-reads the config file and applies it in place; answers with what was added, removed and changed and which settings need a restart, or `422` with the reason the file was refused |
| `GET /api/log-levels` | The root log level, every logger given its own level, and the names of X-Monitor's loggers |
| `POST /api/log-levels` | Sets one logger's level from a JSON body `{"logger": "...", "level": "DEBUG"}`; no `logger` means the root, and `"level": null` makes a named logger inherit again |

```bash
curl -X POST http://localhost:8080/api/log-levels \
  -H "Authorization: Bearer $XMONITOR_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"logger": "x_monitor.core.connectors.ssh_connector", "level": "DEBUG"}'
```

## Prometheus

A Prometheus exposition endpoint is always available at `GET /metrics` (pull) — no configuration required. It exports `x_monitor_up` (per-monitor status: `1` online, `0.75` info, `0.5` warning, `0` failed, `-1` unavailable) and `x_monitor_metric` (every collected metric, labeled by monitor/target/metric). A whole number is written as `1`, not `1.0`. With sign-in on, the scrape needs a `read` token. Point a Prometheus scrape config at it:

```yaml
scrape_configs:
  - job_name: x-monitor
    static_configs:
      - targets: ['x-monitor-host:8080']
```

## InfluxDB

An optional **push** exporter ships metrics to InfluxDB (1.x or 2.x) on an interval. Enable it under `exporters:` in the config:

```yaml
exporters:
  influxdb:
    url: "http://localhost:8086"
    interval: 30
    # InfluxDB 2.x:
    org: "my-org"
    bucket: "x-monitor"
    token: "my-api-token"
    # InfluxDB 1.x: use `database:` instead of org/bucket/token
```

## MQTT and Home Assistant

An optional **push** exporter publishes every monitor's status and metrics to an MQTT broker the moment they change, and announces each one to Home Assistant through [MQTT discovery](https://www.home-assistant.io/integrations/mqtt/#mqtt-discovery), so no agent or custom integration is needed on the Home Assistant side.
```yaml
exporters:
  mqtt:
    host: "mqtt.lan"
    port: 1883                   # 8883 by default when tls is set
    username: "x-monitor"
    password_file: "/run/secrets/mqtt_password"   # or password:
    tls: true                    # or {ca_certs, certfile, keyfile, insecure}
    client_id: "x-monitor-myhost"    # default: x-monitor-<hostname>
    base_topic: "x-monitor"
    discovery_prefix: "homeassistant"
    discovery: true
    retain: true
    interval: 5m                 # optional periodic republish of everything; off by default
```

Topics, with monitor ids and metric names lowercased and reduced to `a-z 0-9 _ -`:

| Topic | Payload |
|---|---|
| `<base>/status` | `online` / `offline` — X-Monitor's availability, also the connection's last will |
| `<base>/<monitor>/status` | `online`, `warning`, `failed` or `unavailable` |
| `<base>/<monitor>/<metric>` | the metric's latest value |

In Home Assistant each monitored host becomes one device (named after the target), and each monitor on it gets a status sensor (an `enum` with the four statuses), a `problem` binary sensor that is on whenever the status is not `online`, and one sensor per metric. A metric's unit and device class follow its name: `_pct` is `%`, `_seconds`/`_ms` a duration, `_bytes`/`_mb`/`_gb` a data size, `temp_c` a temperature in °C, `_dbm` a signal strength. Unique ids are `<base>_<monitor>_<metric>`, so entities survive restarts, and two X-Monitor instances on one broker stay apart by using different `base_topic`s.

Everything is republished when the exporter (re)connects and when Home Assistant sends its birth message (`online` on `<discovery_prefix>/status`). While the broker is unreachable the exporter retries with backoff (up to a minute) and monitoring carries on unaffected.
