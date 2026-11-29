#!/usr/bin/env bash
# Screenshot a running demo: dev/demo/shoot.sh --port 8099 --out /some/dir [page ...]
# Takes Chromium from nixpkgs' Playwright build, which matches the playwright-core version package.json pins.
set -euo pipefail

demo_dir=$(cd "$(dirname "$0")" && pwd)

browsers=$(nix build --no-link --print-out-paths 'nixpkgs#playwright-driver.browsers')

PLAYWRIGHT_BROWSERS_PATH="$browsers" exec node "$demo_dir/shoot.ts" "$@"
