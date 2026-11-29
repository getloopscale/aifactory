#!/usr/bin/env bash
# Installs, builds and restarts the service, the workers and the feeder, then waits for the server and every
# worker that came back to answer. The tunnel is not touched.
#
# A restart does not cut the runs in progress: systemd signals loopzero only (KillMode=mixed), which stops
# taking jobs, waits for the run it is on (up to four hours, see src/server/factory/drain.ts) and exits.
# The workers are restarted without waiting for that (--no-block): each one comes back on the new build once
# its run ends, and the deploy, which holds its lock only for its own commands, never waits hours behind a run.
set -euo pipefail
cd "$(dirname "$0")/.."

# One deploy at a time: two would build in one directory and migrate the same database twice. The lock is held
# by this shell's descriptor 9 and released when it exits. The commands that may run long, or leave a process
# behind, get it closed (`9>&-`), so nothing they start holds the lock after the deploy ended.
mkdir -p .state
exec 9>.state/deploy.lock
flock -n 9 || {
  echo "another deploy is running; nothing was changed" >&2
  exit 1
}

working="select count(*) from task where stage in ('sandbox','build','push','verify','review','pr')"
if busy=$(docker compose exec -T postgres psql -U factory -d factory -At -c "$working" 2>/dev/null 9>&-); then
  if [ "$busy" != "0" ]; then
    echo "$busy task(s) are working; each worker restarts once its run finishes (up to four hours)." >&2
  fi
else
  echo "could not ask the database whether tasks are working; going on" >&2
fi

# The database the service uses: the one .env.local names, else the default scripts/run-server.sh uses.
if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi
export DATABASE_URL="${DATABASE_URL:-postgres://factory:factory@localhost:54329/factory}"

# A tunnel unit that is enabled and cannot be rendered (no cloudflared) stops the deploy before anything changes.
scripts/write-units.sh --check || exit 1

# The evaluation runs agents and takes as long as they take, and the service and the workers of the running build
# keep taking jobs meanwhile. So it never runs against the production schema after a migration the running build
# cannot read: it runs on a copy of the database that is migrated, and production is migrated only after the
# evaluation and the build passed, right before the restart. A failure up to there changes nothing in production
# but node_modules, which the install below brought to what the lockfile names.
pg() { docker compose exec -T postgres "$@" 9>&-; }
{ read -r db_user; read -r db_name; read -r eval_db; read -r eval_url; } < <(node scripts/deploy-db.mjs names) || {
  echo "could not read the database name from DATABASE_URL; nothing was changed" >&2
  exit 1
}

# The URL reaches the helper by its environment, never as an argument, where `ps` would show the password.
# Drizzle's own rule: what the journal holds that is newer than the newest applied migration. A history that
# cannot be read stops the deploy, since the report and the copy would be guesses.
if ! applied=$(pg psql -U "$db_user" -d "$db_name" -At -c "select coalesce(max(created_at), 0) from drizzle.__drizzle_migrations"); then
  echo "could not read the applied migrations; nothing was changed" >&2
  exit 1
fi
pending=$(node scripts/deploy-db.mjs pending "$applied") || {
  echo "could not tell which migrations are pending; nothing was changed" >&2
  exit 1
}

# The dependencies the lockfile names, as the CI installs them: a merge that changed pnpm-lock.yaml is evaluated
# and built with what it names, never with the node_modules of the build before it.
if ! pnpm install --frozen-lockfile 9>&-; then
  echo "the install failed (see above); the database was not migrated and nothing was built or restarted" >&2
  exit 1
fi

# What a failure after the install left: the running build keeps going on the node_modules the install wrote.
after_install="the dependencies were installed from the lockfile, so node_modules may have changed under the running build; the database was not migrated and nothing was built or restarted"

eval_created=
drop_eval() {
  if [ -n "$eval_created" ]; then
    pg psql -U "$db_user" -d postgres -c "drop database if exists \"$eval_db\" with (force)" >/dev/null 2>&1 ||
      echo "could not drop the evaluation database $eval_db; drop it by hand" >&2
    eval_created=
  fi
}
trap drop_eval EXIT

echo "preparing a copy of the database ($eval_db) for the evaluation; the user needs the right to create databases" >&2
eval_created=1
if ! pg psql -U "$db_user" -d postgres -c "create database \"$eval_db\"" >/dev/null ||
  ! { pg pg_dump -U "$db_user" -Fc "$db_name" | pg pg_restore -U "$db_user" -d "$eval_db" --no-owner; }; then
  echo "could not copy the database for the evaluation; $after_install" >&2
  exit 1
fi
if ! DATABASE_URL="$eval_url" pnpm db:migrate 9>&-; then
  echo "the migrations failed on the copy (see above); $after_install" >&2
  exit 1
fi

# When a prompt, an agent or a model changed since evals/baseline.json, the quick cases run again on real
# agents and must do no worse than the baseline (docs/adr/0008). Nothing changed, nothing runs, and neither does
# an agent configuration a recorded pass already measured (the check says which record it accepted).
# The sandboxes' lease goes to the production database, where the running service's supervisor looks for it.
if ! FACTORY_LEASE_DATABASE_URL="$DATABASE_URL" DATABASE_URL="$eval_url" pnpm evals:check 9>&-; then
  echo "the evaluation failed (see above): the agents did worse than the baseline, or the environment failed a case and the run measured too little; $after_install" >&2
  exit 1
fi
drop_eval

# A build that does not start on the migrated schema has no way back but a dump taken before the migration. The dump
# is made in the same container and of the same database the copy above was made from, and checked readable. It is
# taken before the build, so a failed one leaves the build and the units as they were; what the running build
# writes during the build is not in it.
if [ -n "$pending" ]; then
  container=$(docker compose ps -q postgres 9>&-) && [ -n "$container" ] &&
    BACKUP_CONTAINER="$container" BACKUP_PG_USER="$db_user" BACKUP_DB="$db_name" node scripts/backup.mjs 9>&- || {
    echo "could not back up the database before migrating it (see above); $after_install" >&2
    exit 1
  }
fi

# The installed units are copies, so a release that changes one reaches them here. Only the files are written
# and systemd reloaded: nothing is enabled or disabled, so a unit the owner turned off stays off. It runs before
# the restart, after a build that succeeded, so a failed build leaves the installed units as they were.
if ! pnpm build 9>&-; then
  echo "the build failed (see above); the database was not migrated and nothing was restarted" >&2
  exit 1
fi
scripts/write-units.sh
systemctl --user daemon-reload
# From the migration to the restart nothing waits on an agent: the running build cannot read the new schema.
if [ -n "$pending" ]; then
  echo "applying the pending migrations:" >&2
  echo "$pending" | sed 's/^/  /' >&2
else
  echo "no migrations are pending" >&2
fi
if ! pnpm db:migrate 9>&-; then
  echo "the migrations failed (see above); nothing was restarted" >&2
  exit 1
fi
# All at once, so each process drains its own run in parallel. The workers run tasks and the feeder hands them
# out from the same build, so each one left alone keeps the code from before it.
# Every enabled worker is restarted, a stopped one included: try-restart left a stopped worker stopped, and
# the factory ran fewer tasks at once without anyone noticing. The enabled ones are what the boot target
# wants (install-services.sh enables FACTORY_WORKERS of them). The feeder opens issues in real repositories,
# so it is started on purpose, never here: try-restart restarts it only when it already runs.
mapfile -t workers < <(systemctl --user list-dependencies --plain --no-legend default.target |
  grep -oE 'aifactory-worker@[0-9]+\.service' | sort -u)
# The process each worker runs now, so an answer from it is never taken for the new build's.
declare -A before
for w in "${workers[@]}"; do before[$w]=$(systemctl --user show -p MainPID --value "$w" 2>/dev/null || echo 0); done
systemctl --user restart aifactory.service &
pids=($!)
if [ "${#workers[@]}" -gt 0 ]; then
  systemctl --user restart --no-block "${workers[@]}" &
  pids+=($!)
fi
systemctl --user try-restart aifactory-feeder.service &
pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done

# Each call has a limit of its own, so a process that takes the connection and never answers cannot hold the deploy
# and its lock. The waits below are deadlines, not counts of tries, so slow calls do not add up beyond them.
health_seconds="${DEPLOY_HEALTH_SECONDS:-5}"
healthy() { curl -fs --max-time "$health_seconds" -o /dev/null "http://127.0.0.1:$1/api/health" 9>&-; }
wait_seconds="${DEPLOY_WAIT_SECONDS:-40}"
up=
deadline=$((SECONDS + wait_seconds))
while :; do
  healthy 3000 && { up=1; break; }
  [ "$SECONDS" -lt "$deadline" ] || break
  sleep 1
done
if [ -z "$up" ]; then
  echo "aifactory did not answer on :3000" >&2
  journalctl --user -u aifactory.service -n 30 --no-pager >&2
  exit 1
fi
echo "aifactory is up"

# Each worker listens on 300<instance> (aifactory-worker@.service). One still draining its run (deactivating)
# comes back once the run ends, which may be hours away, so it is named and not waited for. Any other must be
# running a new process that answers; one that does not, a crash loop included, fails the deploy by its name.
# The workers restart together, so they share one deadline: every round asks each one not yet settled, and the
# deadline ends the rounds for all of them.
worker_status() {
  local w=$1 n=$2 state pid
  state=$(systemctl --user show -p ActiveState --value "$w" 2>/dev/null || true)
  if [ "$state" = deactivating ]; then
    echo draining
    return
  fi
  pid=$(systemctl --user show -p MainPID --value "$w" 2>/dev/null || echo 0)
  if [ "$state" = active ] && [ "$pid" != 0 ] && [ "$pid" != "${before[$w]}" ] && healthy "$n"; then
    echo up
  fi
}
port() {
  local n=${1#aifactory-worker@}
  echo "300${n%.service}"
}
declare -A status
unsettled=("${workers[@]}")
deadline=$((SECONDS + wait_seconds))
while [ "${#unsettled[@]}" -gt 0 ]; do
  left=()
  for w in "${unsettled[@]}"; do
    s=$(worker_status "$w" "$(port "$w")")
    if [ -n "$s" ]; then status[$w]=$s; else left+=("$w"); fi
  done
  unsettled=("${left[@]}")
  [ "${#unsettled[@]}" -gt 0 ] && [ "$SECONDS" -lt "$deadline" ] || break
  sleep 1
done
down=()
for w in "${workers[@]}"; do
  case ${status[$w]:-down} in
  up) echo "$w is up" ;;
  draining) echo "$w is still draining its run; it comes back on the new build once the run ends, unchecked" >&2 ;;
  *)
    echo "$w did not come back on :$(port "$w")" >&2
    journalctl --user -u "$w" -n 30 --no-pager >&2
    down+=("$w")
    ;;
  esac
done
if [ "${#down[@]}" -gt 0 ]; then
  echo "the deploy finished, but these workers are not running: ${down[*]}" >&2
  exit 1
fi
