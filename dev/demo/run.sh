#!/usr/bin/env bash
# Start the dashboard on the demo fleet: dev/demo/run.sh [--sample] [port]
# Without a port it takes the first free one from 8099 up, so several sessions can each run one.
# --sample runs the homelab-shaped fleet in sample.yaml on moving sample readings instead.
set -euo pipefail

sample=false
if [ "${1:-}" = "--sample" ]; then
    sample=true
    shift
fi

demo_dir=$(cd "$(dirname "$0")" && pwd)
repo_root=$(cd "$demo_dir/../.." && pwd)

# ===== Pick a port =====

port_is_free() {
    ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

port=${1:-}
if [ -z "$port" ]; then
    for candidate in $(seq 8099 8199); do
        if port_is_free "$candidate"; then port=$candidate; break; fi
    done
fi
if [ -z "$port" ] || ! port_is_free "$port"; then
    echo "Port ${port:-8099-8199} is taken; pass a free one: $0 <port>" >&2
    exit 1
fi

# ===== Render the config =====

# One state folder per port, on tmpfs, so a restart keeps that demo's history and logging out clears it.
state_dir="${XDG_RUNTIME_DIR:-/tmp}/x-monitor-demo/$port"
mkdir -p "$state_dir"
config_source="$demo_dir/config.yaml"
if $sample; then config_source="$demo_dir/sample.yaml"; fi
cd "$repo_root"
# The fleet is written as YAML; the server reads the base app's JSON config, with the database and backups beside it.
sed "s/__PORT__/$port/g" "$config_source" | STATE_DIR="$state_dir" node --input-type=module -e '
import { parse } from "yaml";
let text = "";
for await (const chunk of process.stdin) text += chunk;
const dir = process.env.STATE_DIR;
const fleet = parse(text) ?? {};
console.log(JSON.stringify({ database: `${dir}/x-monitor.db`, backups_folder: `${dir}/backups`, plugins_folder: `${dir}/plugins`, ...fleet }, null, 2));
' > "$state_dir/config.json"

# ===== Sign-in =====

# A demo admin whose password is made once per state folder, so nothing to sign in with is kept in the repo.
accounts_file="$state_dir/admins"
if [ ! -s "$accounts_file" ]; then
    head -c 12 /dev/urandom | base64 | tr -d '/+=' > "$state_dir/demo-password"
    node src/server/hash_password.ts demo "$accounts_file" < "$state_dir/demo-password" >/dev/null
fi

echo "X-Monitor demo: http://127.0.0.1:$port  (state in $state_dir)"
echo "Sign in as demo with the password in $state_dir/demo-password"

# ===== Run =====

# The page is served built, so build it once when it is missing.
if [ ! -f out/web/index.html ]; then npx vite build -c config/vite.config.ts >/dev/null; fi
entry=src/server/main.ts
if $sample; then entry=dev/demo/sample.ts; fi
export X_MONITOR_CONFIG="$state_dir/config.json" X_MONITOR_PASSWORD_HASH_FILE="$accounts_file" X_MONITOR_DECLARED_FILE=""
exec node "$entry" --host 127.0.0.1 --port "$port"
