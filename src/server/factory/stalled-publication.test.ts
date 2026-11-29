import { describe, expect, it } from 'vitest'

import type { CommitChecks, PullRequestState } from '../github/pulls'

import { checksOn, stalledPublication } from './stalled-publication'

const at = { repo: 'o/r', token: 't', base: 'main', sha: 'abc' }
const unprotected = (checks: CommitChecks) => ({
  requiredChecks: async () => [],
  checkReports: async () => {
    throw new Error('not read for a base that requires no checks')
  },
  commitChecks: async () => checks,
})
const run = (name: string, conclusion: string) => ({ name, status: 'completed', conclusion })

describe('checksOn, for a base that requires no checks', () => {
  it('is not green when every check on the Version Packages head was cancelled', async () => {
    const seen = await checksOn(
      unprotected({
        checkRuns: [run('ci', 'cancelled'), run('lint', 'cancelled')],
        statuses: 'none',
      }),
      at,
    )
    expect(seen).toEqual({ state: 'pending', failing: [], unprotected: true })
  })

  it('is not green when every check was skipped', async () => {
    const seen = await checksOn(
      unprotected({ checkRuns: [run('ci', 'skipped')], statuses: 'none' }),
      at,
    )
    expect(seen.state).toBe('none')
  })

  it('is green once a check succeeded and none failed or was cancelled', async () => {
    const seen = await checksOn(
      unprotected({ checkRuns: [run('ci', 'success'), run('opt', 'skipped')], statuses: 'none' }),
      at,
    )
    expect(seen).toEqual({ state: 'green', failing: [], unprotected: true })
  })
})

describe('stalledPublication', () => {
  const p = { repository: 'o/r', releaseBranch: 'main', versionPullRequest: null }
  const api = (pr: Partial<PullRequestState>) => ({
    ...unprotected({ checkRuns: [run('ci', 'failure')], statuses: 'none' }),
    findPullRequest: async (_repo: string, _token: string, head: string, base?: string) => ({
      number: 9,
      url: 'u',
      headSha: 'v1',
      draft: false,
      state: 'open' as const,
      merged: false,
      baseRef: base ?? 'main',
      headRepo: 'o/r',
      ...(head === 'changeset-release/main' ? pr : {}),
    }),
  })

  it('is stalled by a failed check on the Version Packages pull request into the release branch', async () => {
    expect(await stalledPublication(api({}), p, 't')).toBe(
      'checks failed on Version Packages #9: ci',
    )
  })

  it('is not stalled by a pull request into another base or from a fork', async () => {
    expect(await stalledPublication(api({ baseRef: 'develop' }), p, 't')).toBeUndefined()
    expect(await stalledPublication(api({ headRepo: 'x/r' }), p, 't')).toBeUndefined()
  })
})
