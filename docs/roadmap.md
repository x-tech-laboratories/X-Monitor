# Roadmap

Long-term direction only. Each piece of work is a [GitHub issue](https://github.com/x-tech-laboratories/X-Monitor/issues).

## Quieter, more trustworthy status

A status shows only once it is confirmed over several cycles (#160), scheduled runs recover on their own (#150, #151),
and something outside X-Monitor notices when it goes silent (#153).

## Security

HTTPS for the dashboard and API (#161), and an agent that runs only what its host allows (#152).

## Wider coverage

More monitors and better readings from the ones there are: boot uptime (#162), public IP (#163), FreshRSS feed errors
(#154), Syncthing conflicts (#155), uptime over a fixed span (#156) and shared sampling (#157). Raspberry Pi hardware
is undecided (#158).

## Exports

Flat files (#164) and more backends beside Prometheus, InfluxDB and MQTT (#165).

## Platforms and X-App

Desktop and Android portals (#147), X-App's NixOS module (#149), stricter types (#148), and the NixOS management
monitors leaving for X-Nix (#159).

## Later: a collector and a web process

Collection and the dashboard share one process and one event loop. Split them when rendering visibly delays
collection under real load, when more than one collector (and so more than one SQLite writer) is wanted, or when the UI
should survive a collector restart. The shape: a collector owning the scheduler, connectors and all writes; a web
process serving a read-only UI and the API; the database plus a notify channel between them, feeding the web side the
state store that is in-process memory today. The design today is in [develop.md](develop.md), **Single process, one
event loop**.

## Not planned

Desktop and session features with no server-monitoring meaning, from LNXlink (`active_window`, `audio_select`,
`bluetooth`, `brightness`, `clipboard`, `media`, `notify`, `screenshot`, `send_keys`, `webcam` and the like) and
Valent's phone-to-desktop sync (`clipboard`, `contacts`, `mousepad`, `mpris`, `sftp`, `share`, `sms`, `telephony` and
the like), and agent-lifecycle modules that do not apply to an agentless design (`update`, `statistics`, `lwt`).
