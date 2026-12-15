#!/usr/bin/env bash
# Moves staging to one release, for a dogfooding round (#1143, ADR 0015): fetches the tag into the staging
# checkout, checks it out, installs, builds (which records the commit `/api/health` reports), migrates the
# staging database and restarts the staging service. Production is never touched: the checkout, the service
# and the database are staging's own, named by the environment, and a run that cannot tell them apart from
# production's changes nothing.
#
#   scripts/deploy-staging.sh <tag>
#
#   FACTORY_DOGFOOD_STAGING_DIR      the staging checkout (not this one)
#   FACTORY_DOGFOOD_STAGING_SERVICE  its systemd user unit, restarted after the build
#   FACTORY_DOGFOOD_STAGING_REMOTE   where the tag is fetched from (a remote name or a URL; default origin)
#
# The staging database is the DATABASE_URL of the staging checkout's own .env.local, never the caller's.
set -euo pipefail

tag="${1:-}"
fail() {
  echo "staging was not deployed: $*" >&2
  exit 1
}
[[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || fail "give the tag to deploy, as in scripts/deploy-staging.sh v1.2.3"
dir="${FACTORY_DOGFOOD_STAGING_DIR:-}"
service="${FACTORY_DOGFOOD_STAGING_SERVICE:-}"
remote="${FACTORY_DOGFOOD_STAGING_REMOTE:-origin}"
[ -n "$dir" ] || fail "FACTORY_DOGFOOD_STAGING_DIR is not set"
[ -n "$service" ] || fail "FACTORY_DOGFOOD_STAGING_SERVICE is not set"
[ -d "$dir" ] || fail "$dir is not a directory"
here=$(cd "$(dirname "$0")/.." && pwd -P)
dir=$(cd "$dir" && pwd -P)
[ "$dir" != "$here" ] || fail "FACTORY_DOGFOOD_STAGING_DIR is this checkout, not staging's"
[ -f "$dir/.env.local" ] || fail "$dir/.env.local is missing, so the staging database is unknown"
case "$service" in aifactory.service | aifactory | aifactory-worker@* | aifactory-feeder*)
  fail "$service is a production unit" ;;
esac

caller_db="${DATABASE_URL:-}"
cd "$dir"

# One deploy of staging at a time: two would build in one directory and migrate the same database twice.
mkdir -p .state
exec 9>.state/deploy-staging.lock
flock -w "${DEPLOY_STAGING_LOCK_SECONDS:-900}" 9 || fail "another deploy of staging held the lock"

# Staging's own environment, and nothing of the caller's database.
unset DATABASE_URL
set -a
# shellcheck disable=SC1091
source .env.local
set +a
[ -n "${DATABASE_URL:-}" ] || fail "$dir/.env.local names no DATABASE_URL"
[ "$DATABASE_URL" != "$caller_db" ] || fail "the staging database is the caller's; nothing was changed"

git fetch --force "$remote" "refs/tags/$tag:refs/tags/$tag" 9>&- || fail "could not fetch $tag from $remote"
git checkout --detach "refs/tags/$tag^{commit}" 9>&- || fail "could not check out $tag in $dir"
commit=$(git rev-parse HEAD)
pnpm install --frozen-lockfile 9>&- || fail "the install of $tag failed (see above); the checkout is at $commit"
pnpm build 9>&- || fail "the build of $tag failed (see above); the database was not migrated"
pnpm db:migrate 9>&- || fail "the migrations of $tag failed (see above); $service was not restarted"
systemctl --user restart "$service" 9>&- || fail "could not restart $service"
echo "staging ($service) runs $tag at $commit"
