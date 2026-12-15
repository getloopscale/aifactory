import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const homes = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

const readIfThere = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)

const withoutDatabase = ({ DATABASE_URL: _unused, ...env }) => env

/**
 * Runs the real deploy script from a copy of the repository layout, with every outside command replaced by
 * one that writes down how it was called. `busy` is what the database says about working tasks.
 */
function deploy({
  busy = '0',
  enabledWorkers = [],
  tunnelEnabled = false,
  checkFails = false,
  migrateFails = false,
  envFile,
  cloudflared = true,
  installedCloudflared = false,
  buildFails = false,
  installedTunnel,
  applied = '300',
  copyFails = false,
  slowEval = false,
  installFails = false,
  backupFails = false,
  workersAfter = {},
  unhealthyPorts = [],
  hangingPorts = [],
  locked = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-test-'))
  homes.push(root)
  mkdirSync(join(root, 'scripts'))
  copyFileSync(new URL('./deploy.sh', import.meta.url), join(root, 'scripts', 'deploy.sh'))
  copyFileSync(
    new URL('./write-units.sh', import.meta.url),
    join(root, 'scripts', 'write-units.sh'),
  )
  chmodSync(join(root, 'scripts', 'write-units.sh'), 0o755)
  copyFileSync(new URL('./deploy-db.mjs', import.meta.url), join(root, 'scripts', 'deploy-db.mjs'))
  const calls = join(root, 'calls.log')
  // The real backup needs a real container (backup.test.mjs covers it); this one writes down what it was given.
  writeFileSync(
    join(root, 'scripts', 'backup.mjs'),
    `import { appendFileSync } from 'node:fs'
const e = process.env
appendFileSync(${JSON.stringify(calls)}, \`backup \${e.BACKUP_CONTAINER} \${e.BACKUP_PG_USER} \${e.BACKUP_DB}\\n\`)
process.exit(${backupFails ? 1 : 0})
`,
  )
  mkdirSync(join(root, 'drizzle', 'meta'), { recursive: true })
  writeFileSync(
    join(root, 'drizzle', 'meta', '_journal.json'),
    JSON.stringify({
      entries: [
        { tag: '0001_a', when: 100 },
        { tag: '0002_renamed_tables', when: 200 },
        { tag: '0003_c', when: 400 },
      ],
    }),
  )
  mkdirSync(join(root, 'ops', 'systemd'), { recursive: true })
  writeFileSync(join(root, 'ops', 'systemd', 'aifactory.service'), 'ExecStart=@ROOT@/run\n')
  writeFileSync(
    join(root, 'ops', 'systemd', 'aifactory-tunnel.service'),
    'ExecStart=@CLOUDFLARED@ run\n',
  )
  if (envFile !== undefined) writeFileSync(join(root, '.env.local'), envFile)
  const home = join(root, 'home')
  mkdirSync(home)
  const units = join(home, '.config', 'systemd', 'user')
  const tunnel = join(units, 'aifactory-tunnel.service')
  if (installedTunnel !== undefined) {
    mkdirSync(units, { recursive: true })
    writeFileSync(tunnel, installedTunnel)
  }
  const bin = join(root, 'bin')
  mkdirSync(bin)
  if (installedCloudflared) {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    writeFileSync(join(elsewhere, 'cloudflared'), '#!/bin/sh\n')
    chmodSync(join(elsewhere, 'cloudflared'), 0o755)
    writeFileSync(tunnel, `ExecStart=${join(elsewhere, 'cloudflared')} run\n`)
  }
  const fake = (name, body = '') => {
    // Each fake also writes down when it got the deploy's lock descriptor, which it should never get.
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> ${calls}\nif [ -e /proc/$$/fd/9 ]; then echo "descriptor 9 open in ${name} $*" >> ${calls}; fi\n${body}\n`,
    )
    chmodSync(join(bin, name), 0o755)
  }
  fake(
    'docker',
    `case "$*" in
*"compose ps -q postgres"*) echo pgcontainer ;;
*"max(created_at)"*) echo ${applied} ;;
*pg_dump*) ${copyFails ? 'exit 1' : 'echo dump'} ;;
*pg_restore*) cat >/dev/null ;;
*"create database"*|*"drop database"*) ;;
*) echo ${busy} ;;
esac`,
  )
  // `pnpm evals:check` is the agent-configuration gate; the deploy must stop when it fails. The build leaves
  // `built` behind, and says whether the deploy's lock was free while it ran.
  const lock = join(root, '.state', 'deploy.lock')
  fake(
    'pnpm',
    `echo "pnpm sees DATABASE_URL=$DATABASE_URL" >> ${calls}\ncase "$*" in build*) touch ${join(root, 'built')}; if flock -n ${lock} true; then echo "lock free during the build" >> ${calls}; fi ;; esac\n${slowEval ? `case "$*" in evals:check*) sleep 1; echo "evaluation finished" >> ${calls} ;; esac` : ''}\n${checkFails ? 'case "$*" in evals:check*) exit 1 ;; esac' : ''}\n${buildFails ? 'case "$*" in build*) exit 1 ;; esac' : ''}\n${installFails ? 'case "$*" in install*) exit 1 ;; esac' : ''}\n${migrateFails ? 'case "$*$DATABASE_URL" in db:migrate*_eval_*) ;; db:migrate*) exit 1 ;; esac' : ''}`,
  )
  // The fake systemctl keeps state: a unit is enabled when a file of its name is in `enabled`. `list-dependencies`
  // answers with those, `enable` and `disable` add and remove them, and `daemon-reload` and the first `restart`
  // copy the installed unit file as it is at that moment. A unit not seeded there is disabled.
  const state = join(root, 'state')
  mkdirSync(join(state, 'enabled'), { recursive: true })
  for (const unit of [
    'aifactory.service',
    ...enabledWorkers,
    ...(tunnelEnabled ? ['aifactory-tunnel.service'] : []),
  ]) {
    writeFileSync(join(state, 'enabled', unit), '')
  }
  // Each worker runs process 100 before the restart; the restart gives it process 200 in the state `workersAfter`
  // names (active by default), and a worker still draining keeps process 100 while it is deactivating.
  mkdirSync(join(state, 'pid'))
  mkdirSync(join(state, 'active'))
  for (const unit of enabledWorkers) {
    writeFileSync(join(state, 'pid', unit), '100')
    writeFileSync(join(state, 'active', unit), 'active')
  }
  const after = Object.entries(workersAfter)
    .map(([u, a]) =>
      a === 'unchanged'
        ? `${u}) ;;`
        : `${u}) echo ${a} > ${state}/active/$u; [ ${a} = deactivating ] || echo 200 > ${state}/pid/$u ;;`,
    )
    .join('\n')
  const installed = join(home, '.config', 'systemd', 'user', 'aifactory.service')
  fake(
    'systemctl',
    `case "$*" in
*" show "*) for u in "$@"; do :; done; case "$*" in *MainPID*) cat ${state}/pid/$u 2>/dev/null || echo 0 ;; *) cat ${state}/active/$u 2>/dev/null || echo inactive ;; esac ;;
*list-dependencies*) ls ${state}/enabled ;;
*daemon-reload*) cat ${installed} > ${state}/at-reload 2>/dev/null ;;
*is-enabled*) for u in "$@"; do :; done; [ -e ${state}/enabled/$u ] ;;
*" enable "*) for u in "$@"; do case "$u" in *.service|*.timer) touch ${state}/enabled/$u ;; esac; done ;;
*" disable "*) for u in "$@"; do rm -f ${state}/enabled/$u; done ;;
*" restart "*) [ -e ${state}/at-restart ] || cat ${installed} > ${state}/at-restart 2>/dev/null
  for u in "$@"; do case "$u" in
${after}
aifactory-worker@*) echo active > ${state}/active/$u; echo 200 > ${state}/pid/$u ;;
esac; done ;;
esac`,
  )
  // A hanging port takes the connection and never answers: the call ends only at its --max-time, as curl's does.
  fake(
    'curl',
    [
      ...unhealthyPorts.map((p) => `case "$*" in *:${p}/*) exit 7 ;; esac`),
      ...hangingPorts.map(
        (p) =>
          `case "$*" in *:${p}/*) t=600; prev=; for a; do [ "$prev" = --max-time ] && t=$a; prev=$a; done; sleep "$t"; exit 28 ;; esac`,
      ),
    ].join('\n'),
  )
  // cloudflared is on the PATH of the deploy, or on none of the directories of it.
  if (cloudflared) fake('cloudflared')
  const path = process.env.PATH.split(':')
    .filter((dir) => !existsSync(join(dir, 'cloudflared')))
    .join(':')
  fake('journalctl')
  // `locked`: another deploy holds the lock while this one starts.
  mkdirSync(join(root, '.state'))
  const script = join(root, 'scripts', 'deploy.sh')
  const [command, args] = locked
    ? ['flock', [join(root, '.state', 'deploy.lock'), 'bash', script]]
    : ['bash', [script]]
  const run = spawnSync(command, args, {
    env: {
      ...withoutDatabase(process.env),
      HOME: home,
      PATH: `${bin}:${path}`,
      DEPLOY_WAIT_SECONDS: '2',
      DEPLOY_HEALTH_SECONDS: '1',
    },
    encoding: 'utf8',
    // A deploy that hangs fails its test instead of holding the suite.
    timeout: 30_000,
  })
  const code = run.status
  // Set when the deploy was still running at the timeout above and was killed.
  const killed = run.signal
  const output = `${run.stdout}${run.stderr}`
  const log = (readIfThere(calls) ?? '').trim().split('\n').filter(Boolean)
  return {
    code,
    output,
    log,
    pnpm: log.filter((l) => l.startsWith('pnpm ') && !l.startsWith('pnpm sees')),
    pnpmEnv: log.filter((l) => l.startsWith('pnpm sees')),
    root,
    bin,
    tunnel: readIfThere(tunnel),
    atReload: readIfThere(join(state, 'at-reload')),
    atRestart: readIfThere(join(state, 'at-restart')),
    enabled: readdirSync(join(state, 'enabled')).sort(),
    systemctl: log.filter((l) => l.startsWith('systemctl ')),
    backups: log.filter((l) => l.startsWith('backup ')),
    built: existsSync(join(root, 'built')),
    killed,
  }
}

describe('the deploy script', () => {
  it('restarts the server, and the feeder only when it is running, after the build', () => {
    const { code, systemctl } = deploy()

    expect(code).toBe(0)
    expect(systemctl).toContain('systemctl --user restart aifactory.service')
    // The feeder opens issues in real repositories, so a deploy never starts it.
    expect(systemctl).toContain('systemctl --user try-restart aifactory-feeder.service')
  })

  it('starts every enabled worker, including one that was stopped', () => {
    const { code, systemctl } = deploy({
      enabledWorkers: ['aifactory-worker@1.service', 'aifactory-worker@2.service'],
    })

    expect(code).toBe(0)
    // try-restart left a stopped worker stopped, and the factory ran fewer tasks at once without saying so.
    expect(systemctl).toContain(
      'systemctl --user restart --no-block aifactory-worker@1.service aifactory-worker@2.service',
    )
  })

  it('touches no worker when none is enabled', () => {
    const { code, systemctl } = deploy()

    expect(code).toBe(0)
    expect(systemctl.filter((l) => l.includes('aifactory-worker@'))).toEqual([])
  })

  it('restarts while a task is working, and says each worker comes back once its run ends', () => {
    const { code, systemctl, output } = deploy({ busy: '2' })

    expect(code).toBe(0)
    expect(systemctl).toContain('systemctl --user restart aifactory.service')
    expect(output).toMatch(
      /2 task\(s\) are working; each worker restarts once its run finishes \(up to four hours\)/,
    )
  })

  it('does not wait for a worker to drain its run, so the next deploy is not held behind it', () => {
    const { systemctl } = deploy({ busy: '1', enabledWorkers: ['aifactory-worker@1.service'] })

    expect(
      systemctl.filter((l) => l.includes('aifactory-worker@') && l.includes(' restart ')),
    ).toEqual(['systemctl --user restart --no-block aifactory-worker@1.service'])
  })

  it('installs, checks the agent configuration on a migrated copy, builds, then migrates production', () => {
    const { code, pnpm } = deploy()

    expect(code).toBe(0)
    expect(pnpm).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm db:migrate',
      'pnpm evals:check',
      'pnpm build',
      'pnpm db:migrate',
    ])
  })

  it('has nothing that waits on an agent between the production migration and the restart', () => {
    const { code, log } = deploy({ slowEval: true })

    expect(code).toBe(0)
    const finished = log.indexOf('evaluation finished')
    const migrations = log.flatMap((l, i) => (l === 'pnpm db:migrate' ? [i] : []))
    const restart = log.findIndex((l) => l.includes(' restart '))
    expect(finished).toBeGreaterThan(-1)
    expect(finished).toBeLessThan(migrations[1])
    expect(log.slice(migrations[1], restart).filter((l) => l.includes('evals:check'))).toEqual([])
    expect(migrations[1]).toBeLessThan(restart)
    expect(log.indexOf('pnpm build')).toBeLessThan(migrations[1])
  })

  it('names the pending migrations before it applies them', () => {
    const { code, output } = deploy({ applied: '200' })

    expect(code).toBe(0)
    expect(output).toMatch(/applying the pending migrations:\n {2}0003_c\n/)
  })

  it('names every migration the journal holds beyond the history, by time and not by number', () => {
    const { output } = deploy({ applied: '100' })

    expect(output).toMatch(/0002_renamed_tables\n {2}0003_c/)
  })

  it('says when no migration is pending', () => {
    const { code, output } = deploy({ applied: '400' })

    expect(code).toBe(0)
    expect(output).toMatch(/no migrations are pending/)
  })

  it('stops before it changes anything when the applied migrations cannot be read', () => {
    const { code, pnpm, systemctl, output } = deploy({ applied: 'x' })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual([])
    expect(systemctl).toEqual([])
    expect(output).toMatch(/could not tell which migrations are pending/)
  })

  it('stops before it changes production when the copy cannot be made', () => {
    const { code, pnpm, systemctl, output, log } = deploy({ copyFails: true })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual(['pnpm install --frozen-lockfile'])
    expect(systemctl).toEqual([])
    expect(output).toMatch(/could not copy the database for the evaluation/)
    expect(output).not.toMatch(/nothing was changed/)
    expect(output).toMatch(/node_modules may have changed under the running build/)
    expect(log.some((l) => l.includes('drop database'))).toBe(true)
  })

  it('removes the evaluation database whether the evaluation passes or fails', () => {
    for (const checkFails of [false, true]) {
      const { log } = deploy({ checkFails })
      const create = log.findIndex((l) => l.includes('create database'))
      const drop = log.findIndex((l) => l.includes('drop database'))
      expect(create).toBeGreaterThan(-1)
      expect(drop).toBeGreaterThan(create)
    }
  })

  it('builds and restarts nothing, and leaves production unmigrated, when the agents do worse than the baseline', () => {
    const { code, pnpm, systemctl, output } = deploy({ checkFails: true })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual(['pnpm install --frozen-lockfile', 'pnpm db:migrate', 'pnpm evals:check'])
    expect(systemctl.filter((l) => l.includes('restart'))).toEqual([])
    expect(output).toMatch(/the agents did worse than the baseline/)
    expect(output).toMatch(/node_modules may have changed under the running build/)
  })

  it('says the install may have changed node_modules when the migrations fail on the copy', () => {
    const script = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8')
    expect(script).not.toMatch(/the migrations failed on the copy[^\n]*nothing was changed/)
    expect(script).toMatch(/the migrations failed on the copy \(see above\); \$after_install/)
  })

  it('records the evaluation lease where the running service reads it, and the cases in the copy', () => {
    const script = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8')
    expect(script).toMatch(
      /FACTORY_LEASE_DATABASE_URL="\$DATABASE_URL" DATABASE_URL="\$eval_url" pnpm evals:check/,
    )
  })

  it('migrates and restarts nothing when the build fails', () => {
    const { code, pnpm, systemctl } = deploy({ buildFails: true })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm db:migrate',
      'pnpm evals:check',
      'pnpm build',
    ])
    expect(systemctl).toEqual([])
  })

  it('gives the evaluation a database of its own and production the one the service uses', () => {
    const { code, pnpmEnv } = deploy()

    expect(code).toBe(0)
    const prod = 'pnpm sees DATABASE_URL=postgres://factory:factory@localhost:54329/factory'
    expect(pnpmEnv[1]).toMatch(
      /^pnpm sees DATABASE_URL=postgres:\/\/factory:factory@localhost:54329\/factory_eval_[0-9a-f]{8}$/,
    )
    expect(pnpmEnv[2]).toBe(pnpmEnv[1])
    expect(pnpmEnv[3]).toBe(prod)
    expect(pnpmEnv[4]).toBe(prod)
  })

  it('migrates production in the database .env.local names, after the evaluation', () => {
    const { code, pnpmEnv } = deploy({ envFile: 'DATABASE_URL=postgres://other/db\n' })

    expect(code).toBe(0)
    expect(pnpmEnv[1]).toMatch(/^pnpm sees DATABASE_URL=postgres:\/\/other\/db_eval_/)
    expect(pnpmEnv[4]).toBe('pnpm sees DATABASE_URL=postgres://other/db')
  })

  it('ends before the restart when the production migration fails', () => {
    const { code, pnpm, systemctl, output } = deploy({ migrateFails: true })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual([
      'pnpm install --frozen-lockfile',
      'pnpm db:migrate',
      'pnpm evals:check',
      'pnpm build',
      'pnpm db:migrate',
    ])
    expect(systemctl.filter((l) => l.includes('restart'))).toEqual([])
    expect(output).toMatch(/the migrations failed/)
  })

  it('has the release unit files installed when systemd reloads, before the first restart', () => {
    const { code, systemctl, atReload, atRestart, root, log } = deploy()

    expect(code).toBe(0)
    const rendered = `ExecStart=${join(root, 'run')}\n`
    expect(atReload).toBe(rendered)
    expect(atRestart).toBe(rendered)
    const order = log.filter((l) => l === 'pnpm build' || l.includes(' restart '))
    expect(order[0]).toBe('pnpm build')
    const reload = systemctl.indexOf('systemctl --user daemon-reload')
    const restart = systemctl.findIndex((l) => l.includes(' restart '))
    expect(reload).toBeGreaterThanOrEqual(0)
    expect(reload).toBeLessThan(restart)
    expect(systemctl.filter((l) => /\b(enable|disable)\b/.test(l))).toEqual([])
  })

  it('renders the tunnel unit with the cloudflared the installed one names when none is on the PATH', () => {
    const { code, tunnel, systemctl } = deploy({
      cloudflared: false,
      installedTunnel: 'old\n',
      installedCloudflared: true,
    })

    expect(code).toBe(0)
    expect(tunnel).toMatch(/^ExecStart=.*\/cloudflared run\n$/)
    expect(systemctl).toContain('systemctl --user restart aifactory.service')
  })

  it('renders the tunnel unit with the installed path even when that path no longer runs', () => {
    const { code, tunnel } = deploy({
      cloudflared: false,
      installedTunnel: 'ExecStart=/gone/cloudflared old\n',
    })

    expect(code).toBe(0)
    expect(tunnel).toBe('ExecStart=/gone/cloudflared run\n')
  })

  it('reads the installed path when the unit writes it in double quotes', () => {
    const { code, tunnel } = deploy({
      cloudflared: false,
      installedTunnel: 'ExecStart="/opt/cloudflared" tunnel run\n',
    })

    expect(code).toBe(0)
    expect(tunnel).toBe('ExecStart=/opt/cloudflared run\n')
  })

  it('renders an enabled tunnel unit with the installed path and does not stop', () => {
    const { code, tunnel } = deploy({
      cloudflared: false,
      tunnelEnabled: true,
      installedTunnel: 'ExecStart=/gone/cloudflared old\n',
    })

    expect(code).toBe(0)
    expect(tunnel).toBe('ExecStart=/gone/cloudflared run\n')
  })

  it('deploys the other units and keeps the installed tunnel unit when no cloudflared runs', () => {
    const installed = 'ExecStart=/usr/bin/other run\n'
    const { code, tunnel, output, systemctl, root, atRestart } = deploy({
      cloudflared: false,
      installedTunnel: installed,
    })

    expect(code).toBe(0)
    expect(tunnel).toBe(installed)
    expect(output).toMatch(/cloudflared is not on PATH.*aifactory-tunnel.service was not written/)
    expect(atRestart).toBe(`ExecStart=${join(root, 'run')}\n`)
    expect(systemctl).toContain('systemctl --user restart aifactory.service')
  })

  it('stops before it writes, builds or restarts when no cloudflared runs and the tunnel is enabled', () => {
    const installed = 'ExecStart=/usr/bin/other run\n'
    const { code, output, tunnel, pnpm, systemctl, atRestart } = deploy({
      cloudflared: false,
      tunnelEnabled: true,
      installedTunnel: installed,
    })

    expect(code).not.toBe(0)
    expect(output).toMatch(/cloudflared/)
    expect(tunnel).toBe(installed)
    expect(pnpm).toEqual([])
    expect(systemctl.filter((l) => /daemon-reload|restart/.test(l))).toEqual([])
    expect(atRestart).toBeUndefined()
  })

  it('deploys without a tunnel unit when none is installed and no cloudflared runs', () => {
    const { code, tunnel, systemctl } = deploy({ cloudflared: false })

    expect(code).toBe(0)
    expect(tunnel).toBeUndefined()
    expect(systemctl).toContain('systemctl --user restart aifactory.service')
  })

  it('leaves the installed units alone when the build fails', () => {
    const installed = 'ExecStart=/old/cloudflared run\n'
    const { code, tunnel, systemctl } = deploy({ buildFails: true, installedTunnel: installed })

    expect(code).not.toBe(0)
    expect(tunnel).toBe(installed)
    expect(systemctl.filter((l) => /daemon-reload|restart/.test(l))).toEqual([])
  })

  it('renders the tunnel unit with the cloudflared of the PATH when there is one', () => {
    const { code, tunnel, bin } = deploy({ installedTunnel: 'old\n' })

    expect(code).toBe(0)
    expect(tunnel).toBe(`ExecStart=${join(bin, 'cloudflared')} run\n`)
  })

  it('exits at once and changes nothing while another deploy holds the lock', () => {
    const { code, output, log } = deploy({ locked: true })

    expect(code).not.toBe(0)
    expect(output).toMatch(/another deploy is running/)
    expect(log).toEqual([])
  })

  it('stops before it migrates, builds or restarts anything when the install fails', () => {
    const { code, pnpm, systemctl, output, log } = deploy({ installFails: true })

    expect(code).not.toBe(0)
    expect(pnpm).toEqual(['pnpm install --frozen-lockfile'])
    expect(systemctl).toEqual([])
    expect(log.some((l) => l.includes('create database'))).toBe(false)
    expect(output).toMatch(/the install failed/)
  })

  it('backs up the database the service uses, in its container, before the build and a pending migration', () => {
    const { code, log, backups } = deploy({
      applied: '200',
      envFile: 'DATABASE_URL=postgres://owner:pw@localhost:54329/prod\n',
    })

    expect(code).toBe(0)
    expect(backups).toEqual(['backup pgcontainer owner prod'])
    const build = log.indexOf('pnpm build')
    const backup = log.indexOf(backups[0])
    const migrations = log.flatMap((l, i) => (l === 'pnpm db:migrate' ? [i] : []))
    // Before the build, so a failed backup leaves the build and the units as they were.
    expect(backup).toBeLessThan(build)
    expect(backup).toBeLessThan(migrations[1])
  })

  it('takes no backup when no migration is pending', () => {
    const { code, backups } = deploy({ applied: '400' })

    expect(code).toBe(0)
    expect(backups).toEqual([])
  })

  it('migrates and restarts nothing when the backup fails', () => {
    const { code, pnpm, systemctl, output, built } = deploy({ backupFails: true })

    expect(code).not.toBe(0)
    expect(pnpm.at(-1)).toBe('pnpm evals:check')
    expect(built).toBe(false)
    expect(systemctl).toEqual([])
    expect(output).toMatch(/could not back up the database before migrating it/)
    expect(output).toMatch(/nothing was built or restarted/)
  })

  it('passes the database URL to its helper by the environment, never as an argument', () => {
    const script = readFileSync(new URL('./deploy.sh', import.meta.url), 'utf8')
    expect(script).toMatch(/node scripts\/deploy-db\.mjs names\)/)
    expect(script).not.toMatch(/deploy-db\.mjs names "\$DATABASE_URL"/)
  })

  it('asks every restarted worker on its own port for its health', () => {
    const { code, log, output } = deploy({
      enabledWorkers: ['aifactory-worker@1.service', 'aifactory-worker@2.service'],
    })

    expect(code).toBe(0)
    expect(log).toContain('curl -fs --max-time 1 -o /dev/null http://127.0.0.1:3001/api/health')
    expect(log).toContain('curl -fs --max-time 1 -o /dev/null http://127.0.0.1:3002/api/health')
    expect(output).toMatch(/aifactory-worker@1.service is up/)
    expect(output).toMatch(/aifactory-worker@2.service is up/)
  })

  it('fails and names the worker that does not come back, with its journal', () => {
    const { code, output, log } = deploy({
      enabledWorkers: ['aifactory-worker@1.service', 'aifactory-worker@2.service'],
      workersAfter: { 'aifactory-worker@2.service': 'activating' },
    })

    expect(code).not.toBe(0)
    expect(output).toMatch(/aifactory-worker@2.service did not come back on :3002/)
    expect(output).toMatch(/these workers are not running: aifactory-worker@2.service$/m)
    expect(output).not.toMatch(/aifactory-worker@1.service did not/)
    expect(log).toContain('journalctl --user -u aifactory-worker@2.service -n 30 --no-pager')
  })

  it('fails for a worker that runs but does not answer', () => {
    const { code, output } = deploy({
      enabledWorkers: ['aifactory-worker@1.service'],
      unhealthyPorts: [3001],
    })

    expect(code).not.toBe(0)
    expect(output).toMatch(/aifactory-worker@1.service did not come back on :3001/)
  })

  it('does not take the answer of the process from before the restart for the new one', () => {
    // The worker still runs process 100 and answers, but that is the old build.
    const { code, output } = deploy({
      enabledWorkers: ['aifactory-worker@1.service'],
      workersAfter: { 'aifactory-worker@1.service': 'unchanged' },
    })

    expect(code).not.toBe(0)
    expect(output).toMatch(/aifactory-worker@1.service did not come back on :3001/)
  })

  it('names a worker still draining its run and does not wait for it', () => {
    const { code, output, log } = deploy({
      busy: '1',
      enabledWorkers: ['aifactory-worker@1.service'],
      workersAfter: { 'aifactory-worker@1.service': 'deactivating' },
    })

    expect(code).toBe(0)
    expect(output).toMatch(/aifactory-worker@1.service is still draining its run/)
    expect(log.some((l) => l.includes(':3001/'))).toBe(false)
  })

  it('ends, and releases its lock, when the server takes the connection and never answers', () => {
    const { code, output, root } = deploy({ hangingPorts: [3000] })

    expect(code).not.toBe(0)
    expect(output).toMatch(/aifactory did not answer on :3000/)
    const after = spawnSync('flock', ['-n', join(root, '.state', 'deploy.lock'), 'true'])
    expect(after.status).toBe(0)
  })

  // These two read what the deploy asked, not how long it took: on a loaded host the rest of the deploy alone can
  // take longer than the deadline, and a limit on the whole run failed with nothing wrong (#1105).
  it('does not wait on a worker that never answers past the shared deadline', () => {
    const { code, killed, output, log } = deploy({
      enabledWorkers: ['aifactory-worker@1.service', 'aifactory-worker@2.service'],
      hangingPorts: [3001],
    })

    expect(killed).toBeNull()
    expect(code).not.toBe(0)
    expect(output).toMatch(/aifactory-worker@1.service did not come back on :3001/)
    expect(output).toMatch(/aifactory-worker@2.service is up/)
    // Each ask hangs for its limit of one second and a round sleeps one more, so a deadline of two seconds leaves
    // room for at most two rounds; a load only makes the rounds slower, so fewer.
    expect(
      log.filter((l) => l.startsWith('curl ') && l.includes(':3001/')).length,
    ).toBeLessThanOrEqual(3)
  })

  it('waits for all the workers within one deadline, not one each, and still names each one', () => {
    const workers = [1, 2, 3, 4].map((n) => `aifactory-worker@${n}.service`)
    const { code, killed, output, log } = deploy({
      enabledWorkers: workers,
      workersAfter: Object.fromEntries(workers.map((w) => [w, 'activating'])),
    })

    expect(killed).toBeNull()
    expect(code).not.toBe(0)
    for (const w of workers) {
      expect(output).toMatch(new RegExp(`${w} did not come back`))
      expect(log).toContain(`journalctl --user -u ${w} -n 30 --no-pager`)
    }
    // One deadline for all four asks them in rounds, each round every worker once; a deadline each would ask
    // the first one until its deadline and only then the next.
    const asked = log
      .filter((l) => l.startsWith('systemctl ') && l.includes(' ActiveState '))
      .map((l) => l.split(' ').at(-1))
      // Only the workers: the state of any other unit the deploy may ask is not a round of the wait.
      .filter((unit) => workers.includes(unit))
    expect(asked.length).toBeGreaterThanOrEqual(workers.length)
    expect(asked).toEqual(asked.map((_, i) => workers[i % workers.length]))
  })

  it('keeps its lock while the build runs, and gives the descriptor to none of the commands that may run long', () => {
    const { code, log } = deploy({
      applied: '200',
      enabledWorkers: ['aifactory-worker@1.service'],
    })

    expect(code).toBe(0)
    expect(log).toContain('pnpm build')
    expect(log).not.toContain('lock free during the build')
    expect(
      log.filter((l) => /^descriptor 9 open in (pnpm|curl|docker compose exec)/.test(l)),
    ).toEqual([])
  })

  it('leaves a unit that was disabled disabled, and one that was enabled enabled', () => {
    // The tunnel and worker 2 were never enabled; the server and worker 1 were.
    const { code, enabled } = deploy({ enabledWorkers: ['aifactory-worker@1.service'] })

    expect(code).toBe(0)
    expect(enabled).toEqual(['aifactory-worker@1.service', 'aifactory.service'])
  })
})

/** Where this machine keeps a command the install script needs, so a test can offer it without the rest of the PATH. */
const which = (name) =>
  spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()

/**
 * Runs the real install script from a copy of the repository layout whose path holds sed's special characters,
 * with a PATH of only the commands it needs, fakes of systemctl and loginctl that write down how they were called,
 * and the node and cloudflared it is given (in directories whose names hold them too).
 */
function install({ node = true, cloudflared = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'install-test-'))
  homes.push(base)
  const root = join(base, 'check#out&\\here')
  mkdirSync(join(root, 'scripts'), { recursive: true })
  copyFileSync(
    new URL('./install-services.sh', import.meta.url),
    join(root, 'scripts', 'install-services.sh'),
  )
  mkdirSync(join(root, 'ops', 'systemd'), { recursive: true })
  writeFileSync(
    join(root, 'ops', 'systemd', 'aifactory.service'),
    'ExecStart=@NODE_BIN@/node @ROOT@/run\nEnvironment=HOME=@HOME@\n',
  )
  writeFileSync(
    join(root, 'ops', 'systemd', 'aifactory-tunnel.service'),
    'ExecStart=@CLOUDFLARED@ run\n',
  )
  const home = join(base, 'home&#')
  const bin = join(base, 'bin')
  const tools = join(base, 'tools#&')
  for (const dir of [home, bin, tools]) mkdirSync(dir)
  const calls = join(base, 'calls.log')
  const fake = (dir, name, body) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  for (const name of ['systemctl', 'loginctl']) fake(bin, name, `echo "${name} $*" >> '${calls}'`)
  for (const name of ['dirname', 'basename', 'mkdir', 'sed', 'seq']) {
    fake(bin, name, `exec ${which(name)} "$@"`)
  }
  if (node) fake(tools, 'node', 'exit 0')
  if (cloudflared) fake(tools, 'cloudflared', 'exit 0')
  const run = spawnSync(which('bash'), [join(root, 'scripts', 'install-services.sh')], {
    env: { HOME: home, USER: 'owner', PATH: `${bin}:${tools}` },
    encoding: 'utf8',
  })
  const units = join(home, '.config', 'systemd', 'user')
  return {
    run,
    root,
    home,
    tools,
    units: existsSync(units) ? readdirSync(units).sort() : [],
    unit: (name) => readIfThere(join(units, name)),
    log: readIfThere(calls) ?? '',
  }
}

describe('the install script', () => {
  it('fills in every path as it is, even with sed special characters, then reloads and enables', () => {
    const { run, root, home, tools, units, unit, log } = install()

    expect(run.status).toBe(0)
    expect(units).toEqual(['aifactory-tunnel.service', 'aifactory.service'])
    expect(unit('aifactory.service')).toBe(
      `ExecStart=${tools}/node ${root}/run\nEnvironment=HOME=${home}\n`,
    )
    expect(unit('aifactory-tunnel.service')).toBe(`ExecStart=${tools}/cloudflared run\n`)
    expect(log).toMatch(/daemon-reload/)
    expect(log).toMatch(/enable aifactory.service aifactory-tunnel.service/)
  })

  it('stops with no cloudflared on the PATH, names it, and writes no unit', () => {
    const { run, units, log } = install({ cloudflared: false })

    expect(run.status).not.toBe(0)
    expect(run.stderr).toMatch(/cloudflared is not on PATH/)
    expect(units).toEqual([])
    expect(log).toBe('')
  })

  it('stops with no node on the PATH, names it, and writes no unit', () => {
    const { run, units, log } = install({ node: false })

    expect(run.status).not.toBe(0)
    expect(run.stderr).toMatch(/node is not on PATH/)
    expect(units).toEqual([])
    expect(log).toBe('')
  })
})
