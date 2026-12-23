{
  description = "X-Monitor — a web-based network and systems monitor for Linux hosts, homelabs and small networks";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    x-app.url = "github:x-tech-laboratories/X-App";
  };

  outputs = { self, nixpkgs, flake-utils, x-app }:
    let
      app = import ./app.nix // { revision = self.rev or self.dirtyRev or null; };
    in
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        x-monitor = x-app.lib.package pkgs app;
      in
      {
        packages.default = x-monitor;
        # The agent, packaged apart from the server so a monitored host never carries the server or the page.
        packages.agent = pkgs.callPackage ./agent-package.nix { };

        apps.default = {
          type = "app";
          program = "${x-monitor}/bin/x-monitor";
        };

        # ping for the ICMP connector's tests and ssh-keygen for the agent key tests.
        devShells.default = x-app.lib.shell pkgs (app // { shell_packages = [ pkgs.iputils pkgs.openssh ]; });
      }
    ) // {
      nixosModules.x-monitor = self.nixosModules.default;
      nixosModules.default = {
        imports = [
          (x-app.lib.module self app)
          (import ./module.nix self)
        ];
      };
      # The monitored-host half, enabled on every host X-Monitor watches through an agent.
      nixosModules.agent = import ./agent-module.nix self;
    };
}
