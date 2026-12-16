self:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.x-monitor;
  inherit (lib)
    mkEnableOption
    mkOption
    mkIf
    types
    literalExpression
    ;

  # The theme block's keys from before Halon, by the token each sets, as `x-monitor config migrate` maps them.
  theme_tokens = {
    primary = "accent";
    background = "surface-default";
    background_muted = "surface-root";
    text = "text-body";
    text_muted = "text-secondary";
    status_online = "status-success";
    status_info = "status-info";
    status_warning = "status-warning-text";
    status_failed = "status-danger";
    status_unavailable = "text-tertiary";
    status_offline = "text-tertiary";
  };

  # A theme block in the current form, or one from before Halon turned into it.
  migrate_theme =
    theme:
    if theme ? colors || !(builtins.any (key: theme_tokens ? ${key}) (builtins.attrNames theme)) then
      theme
    else
      lib.optionalAttrs (theme ? scheme) { scheme = if theme.scheme == "auto" then "system" else theme.scheme; }
      // {
        colors = lib.mapAttrs' (key: value: lib.nameValuePair theme_tokens.${key} value) (lib.filterAttrs (key: _: theme_tokens ? ${key}) theme);
      };

  # The settings in the base app's config form: an older database or auth block is moved, as `x-monitor config
  # migrate` moves it, so a configuration written for an older X-Monitor still evaluates.
  settings = cfg.settings;
  old_database = if builtins.isAttrs (settings.database or null) then settings.database else { };
  old_auth = settings.auth or { };
  migrated =
    builtins.removeAttrs settings [ "database" "auth" "theme" ]
    // lib.optionalAttrs (old_database ? write_batch_seconds) { inherit (old_database) write_batch_seconds; }
    // lib.optionalAttrs (old_auth ? tokens) { inherit (old_auth) tokens; }
    // lib.optionalAttrs (old_auth ? session_hours) { session_seconds = old_auth.session_hours * 3600; }
    // lib.optionalAttrs (old_auth ? remember_days) { remembered_seconds = old_auth.remember_days * 86400; }
    // lib.optionalAttrs (settings ? theme) { theme = migrate_theme settings.theme; };

  configFile =
    if cfg.configFile != null then
      cfg.configFile
    else
      (pkgs.formats.json { }).generate "x-monitor.json" (
        migrated
        // {
          database = "${cfg.dataDir}/x-monitor.db";
          backups_folder = "${cfg.dataDir}/backups";
          plugins_folder = "${cfg.dataDir}/plugins";
        }
      );

  # The install's one owner, written as the service starts: the accounts file as it is, or else authUsername's password
  # hashed, so it never enters the Nix store. The accounts file came first when both were set, so its owner is kept.
  admins_file = "/run/x-monitor/admins";
  write_admins = pkgs.writeShellScript "x-monitor-admins" ''
    set -eu
    install -m 0600 /dev/null ${admins_file}
    ${
      if cfg.accountsFile != null then
        "cat ${lib.escapeShellArg (toString cfg.accountsFile)} > ${admins_file}"
      else
        lib.optionalString (cfg.authUsername != null && cfg.authPasswordFile != null)
          "${cfg.package}/bin/x-monitor-hash-password ${lib.escapeShellArg cfg.authUsername} ${admins_file} < ${lib.escapeShellArg (toString cfg.authPasswordFile)} > /dev/null"
    }
  '';

in
{
  options.services.x-monitor = {

    configFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = literalExpression "./x-monitor.json";
      description = ''
        Path to a pre-written X-Monitor config in JSON, naming its own database and backups folder. Without it the
        config is written from <option>services.x-monitor.settings</option>.
      '';
    };

    group = mkOption {
      type = types.str;
      default = "x-monitor";
      description = "Group under which X-Monitor runs.";
    };

    authUsername = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "admin";
      description = ''
        The name single sign-on or a trusted proxy gives the install's one owner, who signs in on the dashboard with
        the password in <option>authPasswordFile</option>; the two are set together, and are used only without
        <option>accountsFile</option>.
      '';
    };

    authPasswordFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = "/run/secrets/x_monitor_dashboard_password";
      description = ''
        Path to a file on this host containing the owner's password, hashed into the service's accounts file each
        time it starts, so the password never enters the Nix store.
      '';
    };

    accountsFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = "/run/secrets/x_monitor_accounts";
      description = ''
        Path to an accounts file holding the owner's password hash, written by `x-monitor-hash-password`; an install
        has one owner, so a file of several lines signs in with the first. Read at runtime, so it never enters the
        Nix store.
      '';
    };

    environmentFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      example = "/run/secrets/x_monitor_env";
      description = ''
        A file of `X_MONITOR_*` variables for the service, such as the single sign-on settings (`X_MONITOR_OIDC_*`),
        kept out of the Nix store.
      '';
    };

    authSessionSecretFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      description = "No longer used: sessions are kept in X-Monitor's accounts database. Kept so existing configurations still evaluate.";
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.accountsFile != null || (cfg.authUsername != null && cfg.authPasswordFile != null);
        message = "services.x-monitor: set accountsFile, or authUsername with authPasswordFile, so someone can sign in.";
      }
      {
        assertion = (cfg.authUsername == null) == (cfg.authPasswordFile == null);
        message = "services.x-monitor: authUsername and authPasswordFile are set together.";
      }
    ];

    services.x-monitor = {
      user = lib.mkDefault "x-monitor";
      host = lib.mkDefault "0.0.0.0";
      # The accounts file is written as the server starts, from accountsFile or authUsername's password.
      adminsFile = lib.mkDefault null;
      # X-Monitor keeps its own sandbox below, which lets ping open its ICMP socket.
      sandbox = false;
    };

    # X-App's module runs the server; X-Monitor adds ping, the accounts file it writes, its own config and its sandbox.
    systemd.services.x-monitor = {
      # ping, for the ICMP connector, must be on PATH; SSH is spoken natively, so no ssh client is needed.
      path = [ pkgs.iputils ];
      environment = {
        # X-Monitor's config, with an older config's blocks moved, in place of the one X-App's module writes.
        X_MONITOR_CONFIG = lib.mkForce (toString configFile);
        X_MONITOR_PASSWORD_HASH_FILE = admins_file;
        # The known_hosts file the SSH connector's trust-on-first-use keeps lives here, since ProtectHome hides ~/.ssh.
        XMONITOR_SSH_CONTROL_DIR = "/tmp/x-monitor-ssh";
      };
      serviceConfig = {
        ExecStartPre = write_admins;
        Group = lib.mkForce cfg.group;
        WorkingDirectory = cfg.dataDir;
        StateDirectoryMode = lib.mkForce "0750";
        # Its data folder is group-readable, so new files keep systemd's usual umask rather than X-App's 0077.
        UMask = lib.mkForce "0022";
        RuntimeDirectory = "x-monitor";
        RuntimeDirectoryMode = "0700";
        EnvironmentFile = lib.mkIf (cfg.environmentFile != null) cfg.environmentFile;
        PrivateTmp = true;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ReadWritePaths = [ cfg.dataDir ];
        # ping needs CAP_NET_RAW to open its ICMP socket; grant just that one
        # (ambient so the unprivileged service process actually receives it).
        CapabilityBoundingSet = [ "CAP_NET_RAW" ];
        AmbientCapabilities = [ "CAP_NET_RAW" ];
        LockPersonality = true;
        RestrictNamespaces = true;
        RestrictRealtime = true;
        SystemCallFilter = [ "@system-service" ];
      };
    };

    users.users.x-monitor = lib.mkIf (cfg.user == "x-monitor") {
      isSystemUser = true;
      group = cfg.group;
      home = cfg.dataDir;
      description = "X-Monitor service user";
    };

    users.groups.x-monitor = lib.mkIf (cfg.group == "x-monitor") { };

  };
}
