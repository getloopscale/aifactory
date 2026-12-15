import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { deployFromEnv, readServed, servedReason, stagingPreflight, type Served } from './staging'

const SHA = 'b'.repeat(40)
const OLD = 'ab40351b'.padEnd(40, '0')
const ROUND = { tag: 'v0.24.0', sha: SHA }

describe('servedReason', () => {
  it('is nothing when staging serves the tag’s commit', () => {
    expect(servedReason({ commit: SHA }, ROUND)).toBeUndefined()
  })

  it('names the commit staging serves instead', () => {
    expect(servedReason({ commit: OLD }, ROUND)).toBe(
      'staging serves commit ab40351b0000, not v0.24.0 (bbbbbbbbbbbb)',
    )
  })

  it('never takes an unknown build for the tag’s', () => {
    expect(servedReason({ commit: null }, ROUND)).toBe(
      'staging serves a build that does not name its commit, not v0.24.0 (bbbbbbbbbbbb)',
    )
    expect(servedReason({ error: 'fetch failed' }, ROUND)).toBe(
      'staging did not say which commit it serves: fetch failed',
    )
  })
})

/** A clock that `sleep` moves, and a staging that answers `answers` in turn (the last one again). */
function clock(answers: Served[]) {
  let t = 0
  const reads: number[] = []
  return {
    reads,
    now: () => t,
    sleep: async (ms: number) => void (t += ms),
    served: async () => {
      reads.push(t)
      return answers[Math.min(reads.length - 1, answers.length - 1)]
    },
  }
}

describe('stagingPreflight', () => {
  it('deploys the tag, then waits for staging to come back on its commit', async () => {
    const deployed: string[] = []
    const c = clock([{ error: 'ECONNREFUSED' }, { commit: OLD }, { commit: SHA }])
    const reason = await stagingPreflight(
      { ...c, deploy: async (tag) => void deployed.push(tag) },
      ROUND,
    )
    expect(reason).toBeUndefined()
    expect(deployed).toEqual(['v0.24.0'])
    expect(c.reads).toHaveLength(3)
  })

  it('gives up with the reason once the wait is over', async () => {
    const c = clock([{ commit: OLD }])
    const reason = await stagingPreflight({ ...c, deploy: async () => {}, waitMs: 10_000 }, ROUND)
    expect(reason).toContain('staging serves commit ab40351b0000')
    expect(c.reads.at(-1)).toBeGreaterThanOrEqual(10_000)
  })

  it('reads staging once, with no wait, when nothing deploys it', async () => {
    const c = clock([{ commit: OLD }, { commit: SHA }])
    expect(await stagingPreflight(c, ROUND)).toContain('staging serves commit')
    expect(c.reads).toEqual([0])
  })

  it('reads nothing after a deploy that failed, and says why', async () => {
    const c = clock([{ commit: SHA }])
    const reason = await stagingPreflight(
      {
        ...c,
        deploy: async () => {
          throw new Error('staging was not deployed: the build of v0.24.0 failed')
        },
      },
      ROUND,
    )
    expect(reason).toBe(
      'staging could not be deployed to v0.24.0: staging was not deployed: the build of v0.24.0 failed',
    )
    expect(c.reads).toEqual([])
  })
})

describe('readServed', () => {
  const answering = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

  it('reads the commit staging’s health names', async () => {
    let asked = ''
    const fetcher = (async (url: URL) => {
      asked = String(url)
      return new Response(JSON.stringify({ status: 'ok', commit: SHA }))
    }) as unknown as typeof fetch
    expect(await readServed('https://staging.example/panel', fetcher)).toEqual({ commit: SHA })
    expect(asked).toBe('https://staging.example/api/health')
  })

  it('is an unknown commit for a health answer without one', async () => {
    expect(await readServed('https://s.example', answering(200, { status: 'ok' }))).toEqual({
      commit: null,
    })
  })

  it('is an error for a refusal or a failed read', async () => {
    expect(await readServed('https://s.example', answering(502, {}))).toEqual({
      error: '/api/health answered 502',
    })
    const failing = (async () => {
      throw new Error('fetch failed')
    }) as unknown as typeof fetch
    expect(await readServed('https://s.example', failing)).toEqual({ error: 'fetch failed' })
  })
})

describe('deployFromEnv', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })
  function checkout(script: string) {
    const root = mkdtempSync(join(tmpdir(), 'staging-deploy-'))
    roots.push(root)
    mkdirSync(join(root, 'scripts'))
    writeFileSync(join(root, 'scripts', 'deploy-staging.sh'), `#!/usr/bin/env bash\n${script}\n`)
    chmodSync(join(root, 'scripts', 'deploy-staging.sh'), 0o755)
    return root
  }

  it('deploys nothing when no staging checkout is configured', () => {
    expect(deployFromEnv({})).toBeUndefined()
    expect(deployFromEnv({ FACTORY_DOGFOOD_STAGING_DIR: ' ' })).toBeUndefined()
  })

  it('runs the repository’s staging deploy with the tag', async () => {
    const root = checkout('echo "$1 $FACTORY_DOGFOOD_STAGING_DIR" > "$(dirname "$0")/ran"')
    const deploy = deployFromEnv({ FACTORY_DOGFOOD_STAGING_DIR: '/srv/staging' }, root)!
    await deploy('v0.24.0')
    expect(readFileSync(join(root, 'scripts', 'ran'), 'utf8')).toBe('v0.24.0 /srv/staging\n')
  })

  it('fails with what the deploy printed last', async () => {
    const root = checkout(
      'echo "building" >&2; echo "staging was not deployed: the build failed" >&2; exit 1',
    )
    const deploy = deployFromEnv({ FACTORY_DOGFOOD_STAGING_DIR: '/srv/staging' }, root)!
    await expect(deploy('v0.24.0')).rejects.toThrow(
      'building\nstaging was not deployed: the build failed',
    )
  })
})
