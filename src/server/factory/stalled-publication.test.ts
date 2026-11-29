import { describe, expect, it } from 'vitest'

import type { CommitChecks } from '../github/pulls'

import { checksOn } from './stalled-publication'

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
