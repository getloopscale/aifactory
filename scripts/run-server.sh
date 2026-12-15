#!/usr/bin/env bash
# What the aifactory service runs: wait for Postgres, refuse a database with a migration pending, serve the build.
# The environment comes from .env.local; the server listens on this machine only.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
source .env.local
set +a
export DATABASE_URL="${DATABASE_URL:-postgres://factory:factory@localhost:54329/factory}"
export PORT="${PORT:-3000}" HOST=127.0.0.1

for _ in $(seq 1 60); do
  (exec 3<>/dev/tcp/127.0.0.1/54329) 2>/dev/null && break
  sleep 2
done

# No process migrates when it starts: scripts/deploy.sh applies the migrations only after the evaluation and the
# build passed (#641), and a restart in between would apply them with neither, under a build that cannot read
# them (#798). A migration the checkout holds and the database lacks stops the start and names it; a first install
# migrates by hand before it starts the services (docs/como-funciona.md, "Serviços").
if ! node scripts/deploy-db.mjs startup; then
  echo "refusing to start: the database is not at the migrations this checkout holds; scripts/deploy.sh applies them" >&2
  exit 1
fi
[ -f .loopzero/manifest.json ] || pnpm build
# A process with no GitHub App (a staging, a preview) says so here, once; the crons that need it skip their passes
# and say it once more, not on every pass (#1143).
if [ -z "${GITHUB_APP_ID:-}" ] || [ -z "${GITHUB_APP_PRIVATE_KEY_PATH:-}" ]; then
  echo "no GitHub App is configured (GITHUB_APP_ID or GITHUB_APP_PRIVATE_KEY_PATH is not set): the crons that ask GitHub skip their passes" >&2
fi
# loopzero itself becomes the service's main process, so a stop's SIGTERM reaches it with no wrapper between
# (KillMode=mixed signals only the main process). Its shim execs node.
exec node_modules/.bin/loopzero start
