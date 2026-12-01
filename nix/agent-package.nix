{
  lib,
  buildNpmPackage,
  importNpmLock,
  nodejs_24,
  makeWrapper,
}:

buildNpmPackage {
  pname = "x-monitor-agent";
  version = (lib.importJSON ../package.json).version;

  # The agent runs X-Monitor's engine and monitors so it can collect on its own, but never the server or the page.
  src = lib.fileset.toSource {
    root = ../src;
    fileset = lib.fileset.unions [
      ../src/agent
      ../src/core
      ../src/monitors
      ../src/shared
    ];
  };

  nodejs = nodejs_24;
  # The agent has its own package.json in src/agent, on the X-App agent package, ssh2 and yaml, so a host gets none of
  # the server's or the pages' dependencies. Read from its package-lock.json, so there is no deps hash to keep in step.
  npmRoot = "agent";
  npmDeps = importNpmLock { npmRoot = ../src/agent; };
  npmConfigHook = importNpmLock.npmConfigHook;

  nativeBuildInputs = [ makeWrapper ];

  # The agent runs its .ts files as they are, so there is nothing to build.
  dontNpmBuild = true;

  # Node will not run .ts files from under a node_modules folder, so the agent lives in lib/x-monitor-agent.
  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/x-monitor-agent/src
    cp -r agent/package.json agent/node_modules $out/lib/x-monitor-agent/
    cp -r agent core monitors shared $out/lib/x-monitor-agent/src/
    rm -rf $out/lib/x-monitor-agent/src/agent/node_modules

    makeWrapper ${lib.getExe nodejs_24} $out/bin/x-monitor-agent \
      --add-flags $out/lib/x-monitor-agent/src/agent/main.ts

    runHook postInstall
  '';

  meta = {
    description = "The X-Monitor agent, which runs commands, watches events and can run its host's monitors for the X-Monitor server";
    license = lib.licenses.gpl3Plus;
    mainProgram = "x-monitor-agent";
  };
}
