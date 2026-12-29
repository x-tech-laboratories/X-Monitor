# X-Monitor

[![AI readiness](https://img.shields.io/endpoint?url=https://x-tech-laboratories.github.io/badges/x-tech-laboratories/X-Monitor.json)](https://x-tech-laboratories.github.io/guidelines/readiness/)

<a href="https://liberapay.com/BeatLink/donate"><img alt="Donate using Liberapay" src="https://liberapay.com/assets/widgets/donate.svg"></a> <a href="https://ko-fi.com/I4V52ANK6N"><img alt="Support me on Ko-fi" src="https://ko-fi.com/img/githubbutton_sm.svg"></a>

[![Nix Flake](https://img.shields.io/badge/Nix-Flake-5277C3?style=for-the-badge&logo=nixos&logoColor=white)](nix/flake.nix)

X-Monitor is a web-based network and systems monitor for Linux hosts, homelabs and small networks, inspired by Uptime Kuma, Prometheus, Grafana and Loki. One dashboard watches your machines, services and devices, and can act on them too: restart a service, reboot a host, wake it over the network.

![The X-Monitor overview page on the demo fleet's sample data](docs/images/overview.png)

## Features

- **Agent or agentless**: run the small X-Monitor agent on hosts you control for live events, or reach any host over SSH, HTTP, DNS and ICMP. Every monitor works either way.
- **Live dashboard**: status, latency history, charts and logs, in a light and a dark theme.
- **Log search**: search the systemd journal of every host at once by time, priority, unit and text, and group the results by host, unit or priority.
- **Notifications**: to the desktop, ntfy, email, webhooks or about a hundred services through Apprise, when a monitor fails, keeps failing or recovers.
- **Actions**: restart services, run your own commands, and reboot, suspend or wake hosts, each confirmed and logged.
- **Groups and links**: nest monitors by host, service or location, and show one monitor in several groups at once.
- **Plugins**: each monitor type is a small TypeScript plugin, and you can add your own as a plugin folder.
- **Exports**: Prometheus, InfluxDB, and MQTT with Home Assistant discovery.

## Quick start

You need Node 24 or newer, and SSH access to the hosts you want to watch (or the agent installed on them).

```bash
npm ci
npm run build
npm run hash-password -- password.hash          # the owner's password, asked for
X_MONITOR_CONFIG=config.example.json X_MONITOR_PASSWORD_HASH_FILE=password.hash npm start
```

Then open <http://localhost:8080> and sign in. `config.example.json` is a working config that watches this machine. A
minimal one:

```json
{
  "database": "state/x-monitor.db",
  "backups_folder": "state/backups",
  "plugins": [
    {
      "name": "Home",
      "type": "group",
      "children": [
        { "name": "Router", "type": "uptime", "target_host": "192.168.1.1" },
        { "name": "Nginx", "type": "systemd_service", "service_name": "nginx.service", "ssh_config": { "host": "web-01.example.com", "username": "x-monitor" } }
      ]
    }
  ]
}
```

An older YAML `config.yaml` converts with `x-monitor config migrate config.yaml > config.json`; see
[configuration](docs/configuration.md#from-an-older-configyaml).

With Nix, `nix build ./nix` builds the server, `nix develop ./nix` opens a dev shell, and the flake's NixOS modules
(`github:x-tech-laboratories/X-Monitor?dir=nix`) run the server (`services.x-monitor`) and the agent
(`services.x-monitor-agent`). To look around without any hosts, `dev/demo/run.sh --sample` starts the dashboard on a
made-up fleet.

## Built on X-App

X-Monitor runs on the [X-App](https://github.com/x-tech-laboratories/X-App) base app: `src/app.ts` describes it with
`define_app`, `src/server/main.ts` is `run_server` with X-Monitor's engine as its services, and `src/web/main.tsx` is
`render_app` with X-Monitor's views as its pages, styled by Halon.

- **One owner**: an install belongs to one person, who signs in with the one password in the file named by
  `X_MONITOR_PASSWORD_HASH_FILE` (written by `npm run hash-password`); there are no other users or roles. Single sign-on
  comes from `X_MONITOR_OIDC_*`. Programs get tokens: a `read` token changes nothing, a `control` token also acts on
  monitors, and a `push` token only pushes heartbeats.
- **API**: every call the page makes is served at `/api/monitor/<name>`, described at `/api/openapi.json` and offered as
  MCP tools at `/api/mcp`, beside the REST routes scripts already use. A script sends a token made on Your account, or
  one declared in the config's `tokens` (`x-monitor token new`).
- **Backups**: the state database is backed up daily into `backups_folder`, under Settings → Backups.
- **Notifications**: the server sends them through the channels in the config's `notifications`, by its own rules.
- **Plugins**: monitor types from `plugin_paths`, and page plugins from `plugins_folder`, listed and added under Settings → Plugins.

## Development

The app is TypeScript on Node 24: the base app's Fastify server (`src/server`), a React page bundled by Vite
(`src/web`), the agent (`src/agent`), and between them the engine (`src/core`) and the monitor types (`src/monitors`),
which the server and the agent both run, and `src/shared` for what the page may import too. The configs are in
`config/` and everything Nix in `nix/`.

```bash
npm run dev:server   # the server against config.example.json, restarting on changes
npm run dev:web      # the page with hot reload, calling the dev server
npm test             # vitest
npm run lint         # oxlint
```

`dev/demo/run.sh --sample` runs the dashboard on sample readings and `dev/demo/shoot.sh` screenshots it; see
[dev/demo/README.md](dev/demo/README.md).

## Where X-Monitor departs from the Application Standard

- **`src/core` and `src/monitors` beside `src/shared`**: the agent runs the engine and the monitors itself when it
  collects without the server, so that code is shared by the server and the agent but uses Node and must stay out of
  the page; `src/shared` keeps only what the page may import.
- **A portal app without its portals yet**: X-Monitor's work needs the one server that watches the machines, so it has
  nothing to sync and leaves sync out (`sync: false`): its server runs no sync node, Settings has no Sync section, and
  no devices are linked. X-App still has every app name a sync port from 10000 to 32767, so `ports.peer` is 28081,
  though nothing listens on it; the NixOS module leaves `syncPort` unset, and `openFirewall` opens only the web port.
  Its desktop and Android apps, portals onto that server, wait on X-App's portal desktop
  ([#147](https://github.com/x-tech-laboratories/X-Monitor/issues/147)); until then it ships on the web only.
- **Integer row ids**: the metric, status, event, log and job tables are append-only logs that never sync between
  devices, and they open the database the Python X-Monitor wrote in place, so they keep its integer ids rather than
  ids every device can make.
- **No history of edits, items for other apps or import and export**: the database is a log of readings and events
  that are never edited, and its catalogue is the config file, so there are no versions to keep and nothing to import.
- **Its own NixOS module**: the server runs as a fixed `x-monitor` user with `CAP_NET_RAW` for ping and its data
  where the host chooses, and hashes the owner's plain password file at start, which X-App's dynamic-user module does
  not offer; it builds its package and shell with X-App's Nix lib.
- **Unchecked index access**: the TypeScript port's plugins index arrays freely, so the configs leave
  `noUncheckedIndexedAccess` off until they are reworked file by file ([#148](https://github.com/x-tech-laboratories/X-Monitor/issues/148)).
- **Folder plugins run with X-Monitor's full rights**: a monitor type loaded from `plugin_paths`, or a page plugin from
  `plugins_folder`, is not sandboxed, so install only plugins you trust.

## Documentation

- [Configuration](docs/configuration.md): the config file, links, sign-in and API tokens, live reload
- [Plugin reference](docs/plugins.md): every monitor type and its options
- [Agent guide](docs/agent.md): installing and using `x-monitor-agent`
- [Notifications](docs/notifications.md): channels and per-monitor rules
- [Integrations](docs/integrations.md): events feed, REST API, Prometheus, InfluxDB, MQTT
- [Theme](docs/theme.md): light and dark schemes, color overrides
- [Architecture](docs/architecture.md) and [development notes](docs/develop.md): how it is built
- [Moving from Vigil](docs/migrating-from-vigil.md): upgrading from X-Monitor's old name
- [Roadmap](docs/roadmap.md)

## Credits

App icon: [Guard Protection Safe 3](https://www.svgrepo.com/svg/421980/guard-protection-safe-3) from [SVG Repo](https://www.svgrepo.com).

## License

GPL-3.0-or-later
