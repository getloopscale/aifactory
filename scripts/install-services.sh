#!/usr/bin/env bash
# Installs the user services that keep the factory running: the server, the tunnel and the daily backup.
# They start at boot without a login (linger), and restart if they exit.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$HOME/.config/systemd/user"
# Both binaries are resolved before anything is written: a command substitution that fails inside the sed
# arguments would not stop the script, and the unit would name an empty path.
node="$(command -v node || true)"
cloudflared="$(command -v cloudflared || true)"
if [ -z "$node" ]; then echo "node is not on PATH; no unit was written" >&2; exit 1; fi
if [ -z "$cloudflared" ]; then echo "cloudflared is not on PATH; no unit was written" >&2; exit 1; fi
# A path is put in a sed replacement as it is: its \, & and # are escaped.
literal() { printf '%s' "$1" | sed -e 's/[\\&#]/\\&/g'; }
mkdir -p "$dest"
for unit in "$root"/ops/systemd/*; do
  sed -e "s#@ROOT@#$(literal "$root")#g" -e "s#@HOME@#$(literal "$HOME")#g" \
    -e "s#@NODE_BIN@#$(literal "$(dirname "$node")")#g" \
    -e "s#@CLOUDFLARED@#$(literal "$cloudflared")#g" "$unit" > "$dest/$(basename "$unit")"
done
systemctl --user daemon-reload
loginctl enable-linger "$USER"
systemctl --user enable aifactory.service aifactory-tunnel.service aifactory-backup.timer
# The framework runs one job at a time per process. FACTORY_WORKERS=3 adds three processes that only run
# jobs (ports 3001 to 3003), so four tasks can run at once. The crons stay in the main process.
for n in $(seq 1 "${FACTORY_WORKERS:-0}"); do
  systemctl --user enable "aifactory-worker@$n.service"
done
# The backlog feeder is not started with the rest: it opens issues in real repositories, so it is started on
# purpose with `systemctl --user start aifactory-feeder`.
echo "installed in $dest; start them with: systemctl --user start aifactory aifactory-tunnel aifactory-backup.timer"
