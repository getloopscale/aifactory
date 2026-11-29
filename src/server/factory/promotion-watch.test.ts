import { getTableName, type Table } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Database } from '../db'
import type { Incident } from '../line/incident'
import type { FailedRun, PromotionApi, PromotionPull } from '../github/promotion-api'

import {
  passLog,
  pollPromotions,
  type PromotionWatchDeps,
  type PromotionWatchResult,
} from './promotion-watch'

const line = vi.hoisted(() => ({
  watchLine: vi.fn(async () => true),
  openIncident: vi.fn(async (): Promise<Incident | undefined> => undefined),
}))
vi.mock('./promotion-line', () => ({ watchLine: line.watchLine }))
vi.mock('../line/incident', () => ({ openIncident: line.openIncident }))

const quiet: PromotionWatchResult = {
  reruns: 0,
  opened: [],
  commented: [],
  capped: 0,
  line: [],
  errors: [],
}

describe('passLog', () => {
  it('says nothing for a pass that did nothing', () => {
    expect(passLog(quiet)).toEqual([])
  })

  it('logs a pass that reran, opened, commented or held back', () => {
    for (const result of [
      { ...quiet, reruns: 1 },
      { ...quiet, opened: ['u'] },
      { ...quiet, commented: ['o/r#1'] },
      { ...quiet, capped: 1 },
      { ...quiet, line: ['o/r: line stopped'] },
    ]) {
      const lines = passLog(result)
      expect(lines).toHaveLength(1)
      expect(lines[0].level).toBe('log')
      expect(JSON.parse(lines[0].line)).toEqual({
        event: 'watch_promotions',
        reruns: result.reruns,
        opened: result.opened,
        commented: result.commented,
        capped: result.capped,
        line: result.line,
      })
    }
  })

  it('tells why a rerun was skipped as information, never as a failure', () => {
    const lines = passLog({ ...quiet, notes: ['o/r: no actions: write'] })
    expect(lines.map((l) => l.level)).toEqual(['log'])
    expect(JSON.parse(lines[0].line)).toEqual({
      event: 'watch_promotions_rerun_skipped',
      notes: ['o/r: no actions: write'],
    })
  })

  it('reports the errors as errors, apart from what was done', () => {
    const lines = passLog({ ...quiet, opened: ['u'], errors: ['o/r: refused'] })
    expect(lines.map((l) => l.level)).toEqual(['error', 'log'])
    expect(JSON.parse(lines[0].line)).toEqual({
      event: 'watch_promotions_failed',
      errors: ['o/r: refused'],
    })
  })
})

type Repo = { fullName: string; baseBranch: string | null; releaseBranch: string | null }

/**
 * A database that answers the watch's own queries without Postgres: the enabled repositories, no known
 * finding or integrated task, and a claim for every insert.
 */
function fakeDb(repositories: Repo[]): Database {
  const chain = (rows: () => unknown[]): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === 'then') {
            return (resolve: (value: unknown) => void) => resolve(rows())
          }
          return (table?: Table) => {
            if (key === 'from' && table && getTableName(table) === 'repository') {
              return chain(() => repositories)
            }
            return chain(rows)
          }
        },
      },
    )
  return {
    select: () => chain(() => []),
    insert: () => chain(() => [{ id: 1 }]),
    update: () => chain(() => [{ id: 1 }]),
    delete: () => chain(() => []),
  } as unknown as Database
}

const PULL: PromotionPull = { number: 7, url: 'https://github.com/o/r/pull/7', headSha: 'sha7' }
const FAILED: FailedRun = {
  id: 3,
  name: 'lint',
  url: 'https://github.com/o/r/runs/3',
  summary: 'lint failed',
  actions: false,
}

describe('pollPromotions with an integration branch of its own', () => {
  let opened: string[]
  let created: { title: string; body: string }[]
  let merged: (PromotionPull & { mergedAt: Date }) | undefined

  beforeEach(() => {
    opened = []
    created = []
    merged = undefined
    line.watchLine.mockClear()
    line.openIncident.mockReset()
    line.openIncident.mockResolvedValue(undefined)
  })

  const api = (open: (head: string, base: string) => boolean): PromotionApi => ({
    openPullRequest: async (_repo, _token, head, base) => {
      opened.push(`${head}->${base}`)
      return open(head, base) ? PULL : undefined
    },
    lastMergedPullRequest: async () => merged,
    failedChecks: async (_repo, _token, sha) => (sha === PULL.headSha ? [FAILED] : []),
    headChecks: async () => ({ pending: 0, succeeded: 1 }),
    jobAttempt: async () => ({ runId: 1, attempt: 2 }),
    jobLog: async () => '',
    annotations: async () => ['src/a.ts:1 error no-unused-vars'],
    rerunFailedJobs: async () => ({ started: true }),
    issueOpen: async () => true,
  })

  const deps = (
    repo: Repo,
    open: (head: string, base: string) => boolean,
    overrides: Partial<PromotionWatchDeps> = {},
  ): PromotionWatchDeps => ({
    db: fakeDb([repo]),
    app: {
      installationToken: async () => ({ token: 't', expiresAt: new Date(), actionsWrite: true }),
    },
    api: api(open),
    github: {
      defaultBranch: async () => 'main',
      commentOnIssue: async () => 'c',
      closeIssue: async () => {},
    },
    issues: {
      ensureLabel: async () => {},
      createIssue: async (_repo, _token, issue) => {
        created.push(issue)
        return { number: 51, url: 'https://github.com/o/r/issues/51' }
      },
    },
    maxNewIssuesPerRepository: 3,
    ...overrides,
  })

  const TRUNK: Repo = { fullName: 'o/r', baseBranch: 'trunk', releaseBranch: null }
  const fromTrunk = (head: string, base: string) => head === 'trunk' && base === 'develop'

  it('watches the pull request from trunk into develop and files its failed check', async () => {
    const result = await pollPromotions(deps(TRUNK, fromTrunk))
    expect(result.errors).toEqual([])
    expect(opened).toEqual(['trunk->develop', 'develop->main', 'changeset-release/main->main'])
    expect(result.opened).toEqual(['https://github.com/o/r/issues/51'])
    expect(created[0].title).toBe('promotion: `lint` fails on trunk -> develop')
  })

  it('watches workspace into develop for a repository that chose no integration branch', async () => {
    const repo = { ...TRUNK, baseBranch: null }
    await pollPromotions(deps(repo, () => false))
    expect(opened[0]).toBe('workspace->develop')
  })

  it('stops the line on a red promotion from trunk', async () => {
    const result = await pollPromotions(deps(TRUNK, fromTrunk, { lineMode: 'auto' }))
    expect(line.watchLine).toHaveBeenCalledTimes(1)
    expect(line.watchLine.mock.calls[0]).toEqual([
      expect.objectContaining({ repo: 'o/r', mode: 'auto' }),
      [expect.objectContaining({ name: 'lint' })],
      { pull: PULL, head: 'trunk', base: 'develop' },
    ])
    expect(result.opened).toEqual([])
  })

  it('does not take a red promotion from workspace for the line of a trunk repository', async () => {
    const fromWorkspace = (head: string) => head === 'workspace'
    await pollPromotions(deps(TRUNK, fromWorkspace, { lineMode: 'auto' }))
    expect(opened[0]).toBe('trunk->develop')
    expect(line.watchLine).not.toHaveBeenCalled()
  })

  it('settles the line with a promotion from trunk that merged green', async () => {
    const openedAt = new Date('2026-11-28T10:00:00Z')
    line.openIncident.mockResolvedValue({ openedAt } as Incident)
    merged = { number: 8, url: 'u', headSha: 'sha8', mergedAt: new Date('2026-11-29T10:00:00Z') }
    await pollPromotions(deps(TRUNK, () => false, { lineMode: 'auto' }))
    expect(line.watchLine).toHaveBeenCalledTimes(1)
    expect(line.watchLine.mock.calls[0].slice(1)).toEqual([
      [],
      { pull: merged, head: 'trunk', base: 'develop' },
    ])
  })
})
