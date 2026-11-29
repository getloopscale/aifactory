import { describe, expect, it } from 'vitest'

import type { Database } from '../db'
import { watch } from '../db/schema'
import type { GithubApp } from '../github/app'
import type { CommitChecks, GithubApi } from '../github/pulls'

import { blameRelease, classify, pollWatches, releaseState, watchLog } from './watch'

const run = (name: string, status: string, conclusion: string | null) => ({
  name,
  status,
  conclusion,
})
const checks = (
  runs: ReturnType<typeof run>[],
  statuses: CommitChecks['statuses'] = 'none',
): CommitChecks => ({
  checkRuns: runs,
  statuses,
})

describe('classify', () => {
  it('is green when every check finished well', () => {
    expect(
      classify(checks([run('ci', 'completed', 'success'), run('lint', 'completed', 'neutral')])),
    ).toEqual({
      state: 'green',
      failing: [],
    })
    expect(classify(checks([], 'success')).state).toBe('green')
  })

  it('is red as soon as one check failed, even while others still run', () => {
    expect(
      classify(checks([run('ci', 'completed', 'failure'), run('slow', 'in_progress', null)])),
    ).toEqual({ state: 'red', failing: ['ci'] })
    for (const conclusion of ['timed_out', 'action_required', 'startup_failure']) {
      expect(classify(checks([run('x', 'completed', conclusion)])).state).toBe('red')
    }
  })

  it('counts a failing commit status as red, and names it', () => {
    expect(classify(checks([run('ci', 'completed', 'success')], 'failure'))).toEqual({
      state: 'red',
      failing: ['commit status'],
    })
    expect(classify(checks([], 'error')).state).toBe('red')
  })

  it('does not call a commit broken because a run was cancelled or skipped', () => {
    expect(
      classify(
        checks([
          run('old', 'completed', 'cancelled'),
          run('opt', 'completed', 'skipped'),
          run('ci', 'completed', 'success'),
        ]),
      ).state,
    ).toBe('green')
  })

  it('is pending while something still runs', () => {
    expect(classify(checks([run('ci', 'queued', null)])).state).toBe('pending')
    expect(classify(checks([run('ci', 'completed', 'success')], 'pending')).state).toBe('pending')
  })

  it('is none, not green, when nothing reported at all', () => {
    expect(classify(checks([]))).toEqual({ state: 'none', failing: [] })
  })
})

describe('classify, for the release watch', () => {
  it('reads checks that were all cancelled or skipped as green: they say nothing against a revert', () => {
    expect(classify(checks([run('ci', 'completed', 'cancelled')])).state).toBe('green')
    expect(classify(checks([run('ci', 'completed', 'skipped')])).state).toBe('green')
  })
})

describe('releaseState', () => {
  it('is green only when a check succeeded', () => {
    expect(
      releaseState(checks([run('ci', 'completed', 'success'), run('o', 'completed', 'skipped')])),
    ).toEqual({ state: 'green', failing: [] })
    expect(releaseState(checks([], 'success')).state).toBe('green')
  })

  it('is pending, not green, for a cancelled run, alone or beside a success', () => {
    expect(releaseState(checks([run('ci', 'completed', 'cancelled')])).state).toBe('pending')
    expect(
      releaseState(checks([run('ci', 'completed', 'success'), run('x', 'completed', 'cancelled')]))
        .state,
    ).toBe('pending')
  })

  it('is none when every check was skipped or neutral', () => {
    expect(
      releaseState(checks([run('a', 'completed', 'skipped'), run('b', 'completed', 'neutral')])),
    ).toEqual({ state: 'none', failing: [] })
  })

  it('keeps what classify says of a red, running or empty commit', () => {
    expect(releaseState(checks([run('ci', 'completed', 'failure')])).state).toBe('red')
    expect(releaseState(checks([run('ci', 'queued', null)])).state).toBe('pending')
    expect(releaseState(checks([])).state).toBe('none')
  })
})

describe('classify, at its edges', () => {
  it('does not call a commit broken for a run that has not finished, whatever it says', () => {
    expect(classify(checks([run('ci', 'in_progress', 'failure')])).state).toBe('pending')
    expect(classify(checks([run('ci', 'queued', 'failure')])).failing).toEqual([])
  })

  it('does not call a finished run with no conclusion broken', () => {
    expect(classify(checks([run('ci', 'completed', null)]))).toEqual({
      state: 'green',
      failing: [],
    })
  })

  it('reports nothing failing while it only waits', () => {
    expect(classify(checks([run('ci', 'queued', null)]))).toEqual({ state: 'pending', failing: [] })
  })

  it('waits an hour before giving up on checks that never report', async () => {
    const { WATCH_WINDOW_MS } = await import('./watch')
    expect(WATCH_WINDOW_MS).toBe(3_600_000)
  })
})

describe('blameRelease', () => {
  const failed = (...names: string[]) => checks(names.map((n) => run(n, 'completed', 'failure')))
  const green = checks([run('ci', 'completed', 'success')])

  it('is red when the parent was green', () => {
    expect(blameRelease(failed('ci'), green)).toEqual({ state: 'red', failing: ['ci'], base: [] })
  })

  it('is red when the commit has no parent to compare with', () => {
    expect(blameRelease(failed('ci'), null).state).toBe('red')
  })

  it('does not blame the release for checks that failed on the parent too', () => {
    expect(blameRelease(failed('ci', 'node 22'), failed('ci', 'node 22'))).toEqual({
      state: 'base',
      failing: [],
      base: ['ci', 'node 22'],
    })
  })

  it('names only the new failure when the parent failed on another check', () => {
    expect(blameRelease(failed('ci', 'lint'), failed('ci'))).toEqual({
      state: 'red',
      failing: ['lint'],
      base: ['ci'],
    })
  })

  it('keeps watching while other checks run and the only failure is the base', () => {
    const merge = checks([run('ci', 'completed', 'failure'), run('slow', 'in_progress', null)])
    expect(blameRelease(merge, failed('ci')).state).toBe('pending')
  })

  it('matches commit statuses by context', () => {
    const status = (...contexts: [string, string][]) => ({
      checkRuns: [],
      statuses: 'failure' as const,
      statusContexts: contexts.map(([context, state]) => ({ context, state })),
    })
    expect(
      blameRelease(status(['a', 'failure'], ['b', 'failure']), status(['a', 'failure'])),
    ).toEqual({
      state: 'red',
      failing: ['b'],
      base: ['a'],
    })
  })

  it('passes a merge that is not red through', () => {
    expect(blameRelease(green, failed('ci'))).toEqual({ state: 'green', failing: [], base: [] })
  })
})

type StubWatch = {
  id: number
  repository: string
  sha: string
  pullRequestNumber: number
  tag: string | null
  startedAt: Date
}

/**
 * A database that answers the one select with these watches, in this order, and every update with the
 * row it was asked about, recording what it was set to.
 */
function stubDb(watches: StubWatch[]) {
  const updates: Record<string, unknown>[] = []
  const rows = watches.map((w) => ({ w, title: 'Add truncate', issueNumber: w.id }))
  const db = {
    select: () => ({ from: () => ({ innerJoin: () => ({ where: async () => rows }) }) }),
    update: () => ({
      set: (fields: Record<string, unknown>) => {
        updates.push(fields)
        const where = () => Object.assign(Promise.resolve(), { returning: async () => [{ id: 0 }] })
        return { where }
      },
    }),
  }
  return { db: db as unknown as Database, updates }
}

const at = (iso: string) => new Date(iso)
const watchRow = (id: number, repository: string, startedAt: Date): StubWatch => ({
  id,
  repository,
  sha: `sha${id}`,
  pullRequestNumber: 12,
  tag: null,
  startedAt,
})

const green: CommitChecks = { checkRuns: [run('ci', 'completed', 'success')], statuses: 'none' }

function stubApi(answer: (repository: string) => CommitChecks) {
  const reverted: string[] = []
  const api = {
    commitChecks: async (repository: string) => answer(repository),
    firstParent: async () => null,
    revertPullRequest: async (repository: string) => {
      reverted.push(repository)
      return { number: 41, url: 'u' }
    },
  }
  return { api: api as unknown as GithubApi, reverted }
}

const tokenFor =
  (broken: string): GithubApp['installationToken'] =>
  async (repository) => {
    if (repository === broken) throw new Error('App not installed')
    return { token: 't', expiresAt: new Date() }
  }

describe('pollWatches, one watch at a time', () => {
  it('goes on with the next watch when the first cannot get a token', async () => {
    const { db } = stubDb([
      watchRow(1, 'o/broken', at('2026-11-04T10:50:00Z')),
      watchRow(2, 'o/fine', at('2026-11-04T10:50:00Z')),
    ])
    const { api } = stubApi(() => green)

    const result = await pollWatches({
      db,
      github: { installationToken: tokenFor('o/broken') },
      api,
      now: () => at('2026-11-04T11:00:00Z'),
    })

    expect(result).toEqual({
      green: [2],
      red: [],
      silent: [],
      waiting: 0,
      errors: [{ id: 1, repository: 'o/broken', error: 'App not installed' }],
    })
  })

  it('ends a watch silent, keeping the error, once its read has failed past the window', async () => {
    const { db, updates } = stubDb([watchRow(1, 'o/broken', at('2026-11-04T09:00:00Z'))])
    const { api, reverted } = stubApi(() => green)

    const result = await pollWatches({
      db,
      github: { installationToken: tokenFor('o/broken') },
      api,
      now: () => at('2026-11-04T11:00:00Z'),
      windowMs: 60 * 60_000,
    })

    expect(result.silent).toEqual([1])
    expect(result.errors).toHaveLength(1)
    expect(updates).toEqual([
      {
        status: 'silent',
        endedAt: at('2026-11-04T11:00:00Z'),
        detail: 'the checks could not be read after 60 minutes: App not installed',
      },
    ])
    expect(reverted).toEqual([])
  })

  it('leaves a watch open, opening nothing, when its read fails inside the window', async () => {
    const { db, updates } = stubDb([watchRow(1, 'o/app', at('2026-11-04T10:50:00Z'))])
    const { api, reverted } = stubApi(() => {
      throw new Error('GitHub answered 502')
    })

    const result = await pollWatches({
      db,
      github: { installationToken: tokenFor('none') },
      api,
      now: () => at('2026-11-04T11:00:00Z'),
    })

    expect(result).toMatchObject({ silent: [], waiting: 0, errors: [{ id: 1 }] })
    expect(updates).toEqual([])
    expect(reverted).toEqual([])
  })

  it('reports a watch whose ending fails and goes on with the others', async () => {
    const { db } = stubDb([
      watchRow(1, 'o/a', at('2026-11-04T10:50:00Z')),
      watchRow(2, 'o/b', at('2026-11-04T10:50:00Z')),
    ])
    let calls = 0
    const update = db.update.bind(db)
    ;(db as unknown as { update: unknown }).update = () => {
      calls += 1
      if (calls === 1) throw new Error('connection reset')
      return update(watch)
    }
    const { api } = stubApi(() => green)

    const result = await pollWatches({
      db,
      github: { installationToken: tokenFor('none') },
      api,
      now: () => at('2026-11-04T11:00:00Z'),
    })

    expect(result.green).toEqual([2])
    expect(result.errors).toEqual([{ id: 1, repository: 'o/a', error: 'connection reset' }])
  })
})

describe('watchLog', () => {
  const quiet = { green: [], red: [], silent: [], waiting: 2, errors: [] }

  it('logs nothing for a pass where nothing ended and nothing failed', () => {
    expect(watchLog(quiet)).toBeNull()
  })

  it('logs a pass where only a read failed', () => {
    const errors = [{ id: 3, repository: 'o/r', error: 'boom' }]
    expect(JSON.parse(watchLog({ ...quiet, errors }) ?? '')).toEqual({
      event: 'watch_main',
      ...quiet,
      errors,
    })
  })

  it('logs a pass where a watch ended', () => {
    for (const ended of ['green', 'red', 'silent'] as const) {
      expect(watchLog({ ...quiet, [ended]: [1] })).toContain('"watch_main"')
    }
  })
})
