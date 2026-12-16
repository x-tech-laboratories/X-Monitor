# X-Monitor as X-App's Nix lib builds it; the flake and shell.nix both read it.
{
  name = "x-monitor";
  display_name = "X-Monitor";
  env_prefix = "X_MONITOR";
  src = ../.;
  description = "A web-based network and systems monitor for Linux hosts, homelabs and small networks";
  module_description = "a network and systems monitor with its dashboard";
  port = 8080;
  database_file = "x-monitor.db";
  # The server runs the engine and the monitors, which the agent shares.
  sources = [
    "src/core"
    "src/monitors"
    "src/agent"
  ];
  # No desktop or Android app yet; see issue #147.
  desktop = false;
}
