import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const STAGING_DB = 'postgres://staging:s@localhost:54329/staging'
const SHA = 'ab40351b'.padEnd(40, '0')

/**
 * Runs the real script against a staging directory, with git, pnpm and systemctl replaced by commands that
 * write down how they were called (and the DATABASE_URL they saw). `fails` names the call that fails.
 */
function deployStaging(tag, { fails, env = {}, envFile = `DATABASE_URL=${STAGING_DB}\n` } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-staging-test-'))
  roots.push(root)
  const staging = join(root, 'staging')
  mkdirSync(staging)
  if (envFile !== null) writeFileSync(join(staging, '.env.local'), envFile)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const calls = join(root, 'calls.log')
  writeFileSync(calls, '')
  for (const command of ['git', 'pnpm', 'systemctl']) {
    writeFileSync(
      join(bin, command),
      `#!/usr/bin/env bash
echo "${command} $* [db=\${DATABASE_URL:-} cwd=$(pwd)]" >> ${JSON.stringify(calls)}
[ "${command} $1" = "git rev-parse" ] && echo ${SHA}
[ "${command} $*" = ${JSON.stringify(fails ?? '')} ] && exit 1
exit 0
`,
    )
    chmodSync(join(bin, command), 0o755)
  }
  const result = spawnSync(join(import.meta.dirname, 'deploy-staging.sh'), tag ? [tag] : [], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      DATABASE_URL: 'postgres://factory:f@localhost:54329/factory',
      FACTORY_DOGFOOD_STAGING_DIR: staging,
      FACTORY_DOGFOOD_STAGING_SERVICE: 'aifactory-staging.service',
      ...env,
    },
  })
  const log = readFileSync(calls, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(` cwd=${staging}`, '').replace(` [db=${STAGING_DB}]`, ''))
  return { ...result, calls: log }
}

describe('scripts/deploy-staging.sh', () => {
  it('fetches the tag, checks it out, installs, builds, migrates staging and restarts only staging', () => {
    const { status, calls, stdout } = deployStaging('v0.24.0')
    expect(status).toBe(0)
    expect(calls).toEqual([
      'git fetch --force origin refs/tags/v0.24.0:refs/tags/v0.24.0',
      'git checkout --detach refs/tags/v0.24.0^{commit}',
      'git rev-parse HEAD',
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'pnpm db:migrate',
      'systemctl --user restart aifactory-staging.service',
    ])
    expect(stdout).toContain(`runs v0.24.0 at ${SHA}`)
  })

  it('fetches from the remote it is given', () => {
    const { calls } = deployStaging('v1.0.0', {
      env: { FACTORY_DOGFOOD_STAGING_REMOTE: 'https://github.com/o/r.git' },
    })
    expect(calls[0]).toBe(
      'git fetch --force https://github.com/o/r.git refs/tags/v1.0.0:refs/tags/v1.0.0',
    )
  })

  it.each([
    ['pnpm build', 'the build of v0.24.0 failed', 'pnpm db:migrate'],
    [
      'pnpm db:migrate',
      'the migrations of v0.24.0 failed',
      'systemctl --user restart aifactory-staging.service',
    ],
    [
      'git fetch --force origin refs/tags/v0.24.0:refs/tags/v0.24.0',
      'could not fetch v0.24.0',
      'git checkout --detach refs/tags/v0.24.0^{commit}',
    ],
  ])('stops at a failed %s and says so', (failing, said, never) => {
    const { status, stderr, calls } = deployStaging('v0.24.0', { fails: failing })
    expect(status).toBe(1)
    expect(stderr).toContain(said)
    expect(calls).not.toContain(never)
  })

  it.each([
    ['no tag', undefined, {}, 'give the tag to deploy'],
    ['a tag that is an option', '--upload-pack=x', {}, 'give the tag to deploy'],
    [
      'no staging checkout',
      'v1.0.0',
      { FACTORY_DOGFOOD_STAGING_DIR: '' },
      'FACTORY_DOGFOOD_STAGING_DIR is not set',
    ],
    [
      'no staging service',
      'v1.0.0',
      { FACTORY_DOGFOOD_STAGING_SERVICE: '' },
      'FACTORY_DOGFOOD_STAGING_SERVICE is not set',
    ],
    [
      'the production unit',
      'v1.0.0',
      { FACTORY_DOGFOOD_STAGING_SERVICE: 'aifactory.service' },
      'is a production unit',
    ],
    [
      'this checkout',
      'v1.0.0',
      { FACTORY_DOGFOOD_STAGING_DIR: join(import.meta.dirname, '..') },
      'is this checkout',
    ],
  ])('changes nothing with %s', (_case, tag, env, said) => {
    const { status, stderr, calls } = deployStaging(tag, { env })
    expect(status).toBe(1)
    expect(stderr).toContain(said)
    expect(calls).toEqual([])
  })

  it('never migrates the caller’s database', () => {
    const same = deployStaging('v1.0.0', {
      envFile: 'DATABASE_URL=postgres://factory:f@localhost:54329/factory\n',
    })
    expect(same.status).toBe(1)
    expect(same.stderr).toContain('the staging database is the caller')
    expect(same.calls).toEqual([])

    const none = deployStaging('v1.0.0', { envFile: 'PORT=3100\n' })
    expect(none.status).toBe(1)
    expect(none.stderr).toContain('names no DATABASE_URL')
    expect(none.calls).toEqual([])
  })

  it('refuses a staging checkout with no environment of its own', () => {
    const { status, stderr, calls } = deployStaging('v1.0.0', { envFile: null })
    expect(status).toBe(1)
    expect(stderr).toContain('.env.local is missing')
    expect(calls).toEqual([])
  })
})
