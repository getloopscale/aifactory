import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * Runs the real startup script from a copy of the repository layout. `pg` is a fake module whose client answers
 * `applied` (or throws `fails`) and writes down every query; pnpm, sleep and loopzero write down how they were called.
 */
function start({ applied = '200', fails, workerOnly = false, built = true, app = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'run-server-test-'))
  roots.push(root)
  mkdirSync(join(root, 'scripts'))
  copyFileSync(new URL('./run-server.sh', import.meta.url), join(root, 'scripts', 'run-server.sh'))
  copyFileSync(new URL('./deploy-db.mjs', import.meta.url), join(root, 'scripts', 'deploy-db.mjs'))
  writeFileSync(
    join(root, '.env.local'),
    'DATABASE_URL=postgres://factory:secret@localhost:1/factory\n' +
      (app ? 'GITHUB_APP_ID=1\nGITHUB_APP_PRIVATE_KEY_PATH=/k.pem\n' : ''),
  )
  mkdirSync(join(root, '.loopzero'))
  if (built) writeFileSync(join(root, '.loopzero', 'manifest.json'), '{}')
  mkdirSync(join(root, 'drizzle', 'meta'), { recursive: true })
  writeFileSync(
    join(root, 'drizzle', 'meta', '_journal.json'),
    JSON.stringify({
      entries: [
        { tag: '0001_a', when: 100 },
        { tag: '0002_b', when: 200 },
        { tag: '0003_c', when: 300 },
      ],
    }),
  )
  const calls = join(root, 'calls.log')
  writeFileSync(calls, '')
  const pg = join(root, 'node_modules', 'pg')
  mkdirSync(pg, { recursive: true })
  writeFileSync(join(pg, 'package.json'), JSON.stringify({ name: 'pg', main: 'index.js' }))
  writeFileSync(
    join(pg, 'index.js'),
    `const { appendFileSync } = require('node:fs')
class Client {
  async connect() {}
  async query(sql) {
    appendFileSync(${JSON.stringify(calls)}, 'query ' + sql + '\\n')
    ${fails ? `throw new Error(${JSON.stringify(fails)})` : `return { rows: [{ applied: ${JSON.stringify(applied)} }] }`}
  }
  async end() {}
}
module.exports = { Client }
`,
  )
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const fake = (path, name) => {
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> ${calls}\n`)
    chmodSync(path, 0o755)
  }
  fake(join(bin, 'pnpm'), 'pnpm')
  fake(join(bin, 'sleep'), 'sleep')
  mkdirSync(join(root, 'node_modules', '.bin'))
  fake(join(root, 'node_modules', '.bin', 'loopzero'), 'loopzero')
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` }
  delete env.DATABASE_URL
  delete env.GITHUB_APP_ID
  delete env.GITHUB_APP_PRIVATE_KEY_PATH
  if (workerOnly) env.FACTORY_WORKER_ONLY = '1'
  else delete env.FACTORY_WORKER_ONLY
  const run = spawnSync('bash', [join(root, 'scripts', 'run-server.sh')], { env, encoding: 'utf8' })
  const log = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean)
  return {
    code: run.status,
    output: `${run.stdout}${run.stderr}`,
    log: log.filter((l) => !l.startsWith('sleep ')),
  }
}

const migrates = (log) => log.some((l) => /migrate/.test(l) || /^query (?!select )/i.test(l))

describe('the startup script', () => {
  it('starts loopzero when every migration of the checkout was applied, and migrates nothing', () => {
    const { code, log } = start({ applied: '300' })

    expect(code).toBe(0)
    expect(log.at(-1)).toBe('loopzero start')
    expect(migrates(log)).toBe(false)
  })

  it('refuses to start with a migration pending, names it and changes nothing (#798)', () => {
    for (const workerOnly of [false, true]) {
      const { code, output, log } = start({ applied: '100', workerOnly })

      expect(code).not.toBe(0)
      expect(output).toContain('0002_b')
      expect(output).toContain('0003_c')
      expect(output).not.toContain('0001_a')
      expect(output).toContain('scripts/deploy.sh')
      expect(log.some((l) => l.startsWith('loopzero'))).toBe(false)
      expect(log.some((l) => l.startsWith('pnpm'))).toBe(false)
      expect(migrates(log)).toBe(false)
    }
  })

  it('refuses to start when the history cannot be read, without the password', () => {
    const { code, output, log } = start({ fails: 'relation does not exist' })

    expect(code).not.toBe(0)
    expect(output).toContain('could not read the applied migrations')
    expect(output).not.toContain('secret')
    expect(log.some((l) => l.startsWith('loopzero'))).toBe(false)
  })

  it('builds when no build is installed, only after the check passed', () => {
    expect(start({ applied: '300', built: false }).log.slice(-2)).toEqual([
      'pnpm build',
      'loopzero start',
    ])
    expect(start({ applied: '300' }).log.some((l) => l.startsWith('pnpm build'))).toBe(false)
  })

  it('says once at start that no GitHub App is configured, and starts anyway', () => {
    const { code, output, log } = start({ applied: '300' })
    expect(code).toBe(0)
    expect(output.match(/no GitHub App is configured/g)).toHaveLength(1)
    expect(log.at(-1)).toBe('loopzero start')

    expect(start({ applied: '300', app: true }).output).not.toContain('no GitHub App')
  })
})
