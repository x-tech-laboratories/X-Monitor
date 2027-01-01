# Instructions for AI agents

X-Monitor is a network and system monitor for Linux written in TypeScript on the X-App base app: `src/app.ts` defines it,
the server is X-App's `run_server` with the engine as its services, the page X-App's `render_app` styled by Halon, and
an optional agent runs on monitored hosts. Read `README.md` first; the design is in `docs/develop.md`.

## Setup and checks

- `nix develop ./nix` (or `nix-shell nix/shell.nix`) gives Node 24 and the tools the tests need; then `npm ci`.
- `npm run dev:server` starts the server against `config.example.json`; `npm run dev:web` serves the page with hot reload.
- `dev/demo/run.sh` starts the dashboard on a self-contained demo fleet, on its own free port, and `dev/demo/shoot.sh` screenshots it; use them to check a UI change. See `dev/demo/README.md`.
- Run only the tests for what you changed (`npx vitest run tests/monitors/<name>.test.ts`), plus `npx tsc -b` and `npx oxlint <paths>`; CI runs X-App's `app-ci` action (build, coverage against the floor in `config/vitest.config.ts`, lint) in full.

## Rules

- Plugins are pure: they declare requests and parse results, and the engine does all IO. A plugin's page is data (`UI_SPEC`, `custom_view()`), drawn by the page. See `docs/develop.md`.
- The agent carries `src/core` and `src/monitors` but never the server or the page: nothing under `src/agent`, `src/core` or `src/monitors` may import `src/server`, `src/web`, React or Fastify (`tests/agent/imports.test.ts`).
- Secrets reach X-Monitor as file paths or commands read at runtime, never as values in the Nix store.
- Add a test for every behaviour you change, and a failing test first for every bug fix.
- Commit messages follow Conventional Commits and end with an `Assisted-by:` trailer naming the tool.
- Work lands on `main` directly. CI runs once on the push, and a failed run is fixed in the next commit.
- What the base app does (sign-in, settings, backups, the API's routes, the page's shell) is changed in X-App, never by a copy here.

## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is `src/content/docs/standards/`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- **Look in X-App before building anything.** Before adding a feature, widget, helper or style, search X-App for it: the
  module table in its [README](https://github.com/x-tech-laboratories/X-App#readme), its
  [guides](https://github.com/x-tech-laboratories/X-App/tree/main/docs/guides), its source, by what the thing does and
  not only by name, and its open issues. Do the same in [Halon](https://github.com/x-tech-laboratories/Halon) for styling.
  Use what is there; where it falls short, extend it there rather than writing a second one.
- **An app's code is only its own subject.** An app keeps its records, rules and outside services, declared through X-App.
  Anything another app could use, such as saving, syncing, history, forms, lists or a page's layout, goes into X-App, or
  Halon for styling, with tests, a README row and its guide, and the app then uses it. If that is out of reach, open an
  issue for it in X-App and say so.
