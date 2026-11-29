import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Database } from '../db'
import { promotionFinding, repository } from '../db/schema'
import type { NewIssue } from '../github/issues-api'
import type { Incident } from '../line/incident'
import type { FailedRun, PromotionApi, PromotionPull } from '../github/promotion-api'

import {
  CLAIM_STALE_MS,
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
function repositoriesDb(repositories: Repo[]): Database {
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
    db: repositoriesDb([repo]),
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

/** The columns of a where clause, as drizzle renders them, read against a fake row. */
function matches(row: Record<string, unknown>, condition: SQL | undefined): boolean {
  if (!condition) return true
  const { sql, params } = new PgDialect().sqlToQuery(condition)
  const value = (n: string) => params[Number(n) - 1]
  return sql
    .replace(/^\((.*)\)$/, '$1')
    .split(' and ')
    .every((clause) => {
      const [, column, rest] = /^"\w+"\."(\w+)" (.*)$/.exec(clause) ?? []
      const field = row[column.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())]
      if (rest === 'is null') return field === null || field === undefined
      const lt = /^< \$(\d+)$/.exec(rest)
      if (lt) return (field as Date).getTime() < new Date(String(value(lt[1]))).getTime()
      const inList = /^in \((.*)\)$/.exec(rest)
      if (inList) return inList[1].split(', ').some((p) => value(p.slice(1)) === field)
      const eq = /^= \$(\d+)$/.exec(rest)
      if (eq) return value(eq[1]) === field
      throw new Error(`the fake cannot read ${clause}`)
    })
}

type Row = Record<string, unknown>

/**
 * The database a pass writes to, enough of it to run one: findings, one enabled repository, no task.
 * `failLinks` fails that many writes of an issue number; `barrier` holds the reads of findings until that
 * many passes made one, so two passes read the same row before either writes; `findings` shares the rows of
 * another fake.
 */
function fakeDb(options: { failLinks?: number; barrier?: number; findings?: Row[] } = {}) {
  const findings: Row[] = options.findings ?? []
  let failLinks = options.failLinks ?? 0
  const waiting: (() => void)[] = []
  const rowsOf = (table: unknown): Row[] =>
    table === promotionFinding
      ? findings
      : table === repository
        ? [{ fullName: 'paulo/app', releaseBranch: 'main', enabled: true }]
        : []
  const held = async () => {
    if (!options.barrier) return
    await new Promise<void>((resolve) => {
      waiting.push(resolve)
      if (waiting.length >= options.barrier!) waiting.splice(0).forEach((r) => r())
    })
  }
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: async (condition: SQL) => {
          if (table === promotionFinding) await held()
          return rowsOf(table)
            .filter((r) => matches(r, condition))
            .map((r) => ({ ...r }))
        },
      }),
    }),
    insert: () => ({
      values: (v: Row) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const same = findings.some((f) =>
              ['repository', 'checkName', 'signature'].every((k) => f[k] === v[k]),
            )
            if (same) return []
            const now = new Date()
            const row = {
              id: findings.length + 1,
              issueNumber: null,
              issueUrl: null,
              createdAt: now,
              updatedAt: now,
              ...v,
            }
            findings.push(row)
            return [{ id: row.id }]
          },
        }),
      }),
    }),
    update: () => ({
      set: (v: Row) => ({
        where: (condition: SQL) => {
          const run = async () => {
            if ('issueNumber' in v && failLinks > 0) {
              failLinks--
              throw new Error('Connection terminated unexpectedly')
            }
            const hit = findings.filter((r) => matches(r, condition))
            hit.forEach((r) => Object.assign(r, v))
            return hit.map((r) => ({ id: r.id }))
          }
          return { returning: run, then: (ok: () => void, ko: () => void) => run().then(ok, ko) }
        },
      }),
    }),
    delete: () => ({
      where: async (condition: SQL) => {
        const kept = findings.filter((r) => !matches(r, condition))
        findings.splice(0, findings.length, ...kept)
      },
    }),
  } as unknown as Database
  return { db, findings }
}

const LOGS: Record<number, string> = {
  1: 'AssertionError: one',
  2: 'AssertionError: two',
  3: 'AssertionError: three',
}
const NAMES: Record<number, string> = { 1: 'validate', 2: 'unit', 3: 'types' }

function watch(db: Database, jobs: number[], overrides: Partial<PromotionWatchDeps> = {}) {
  const created: NewIssue[] = []
  const runs: FailedRun[] = jobs.map((id) => ({
    id,
    name: NAMES[id],
    url: `https://github.com/paulo/app/actions/runs/9/job/${id}`,
    summary: '',
    actions: true,
  }))
  const api: PromotionApi = {
    lastMergedPullRequest: async () => undefined,
    openPullRequest: async (_repo, _token, head, base) =>
      head === 'workspace' && base === 'develop'
        ? { number: 979, url: 'https://github.com/paulo/app/pull/979', headSha: 'sha0001aaaa' }
        : undefined,
    failedChecks: async () => runs,
    headChecks: async () => ({ pending: 0, succeeded: 1 }),
    jobAttempt: async () => ({ runId: 9, attempt: 2 }),
    jobLog: async (_repo, _token, jobId) => LOGS[jobId],
    annotations: async () => [],
    rerunFailedJobs: async () => ({ started: true }),
    issueOpen: async () => true,
  }
  const deps: PromotionWatchDeps = {
    db,
    app: {
      installationToken: async () => ({ token: 't', expiresAt: new Date(), actionsWrite: true }),
    },
    api,
    github: {
      defaultBranch: async () => 'main',
      commentOnIssue: async () => 'https://github.com/paulo/app/issues/51#c',
      closeIssue: async () => {},
    },
    issues: {
      ensureLabel: async () => {},
      createIssue: async (repo, _token, issue) => {
        created.push(issue)
        const number = 50 + created.length
        return { number, url: `https://github.com/${repo}/issues/${number}` }
      },
    },
    maxNewIssuesPerRepository: 3,
    ...overrides,
  }
  return { created, deps, pass: () => pollPromotions(deps) }
}

/** Leaves the findings as a pass that stopped between the claim and the issue leaves them, `age` ago. */
function unfiled(findings: Row[], age: number) {
  for (const row of findings) {
    Object.assign(row, {
      issueNumber: null,
      issueUrl: null,
      updatedAt: new Date(Date.now() - age),
    })
  }
}

describe('a finding claimed without its issue (#883)', () => {
  it('is filed on the next pass once its claim is older than the limit', async () => {
    const { db, findings } = fakeDb()
    const { created, pass } = watch(db, [1])
    await pass()
    unfiled(findings, CLAIM_STALE_MS + 1000)
    const result = await pass()
    expect(created).toHaveLength(2)
    expect(result.opened).toEqual(['https://github.com/paulo/app/issues/52'])
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ issueNumber: 52, lastSha: 'sha0001aaaa' })
  })

  it('is left alone while its claim is recent: the pass that took it may still be filing it', async () => {
    const { db, findings } = fakeDb()
    const { created, pass } = watch(db, [1])
    await pass()
    unfiled(findings, 60_000)
    await pass()
    expect(created).toHaveLength(1)
    expect(findings[0].issueNumber).toBeNull()
  })

  it('is taken over by one of two passes that read it at once', async () => {
    const { db, findings } = fakeDb()
    const first = watch(db, [1])
    await first.pass()
    unfiled(findings, CLAIM_STALE_MS + 1000)
    const racing = fakeDb({ barrier: 2, findings }).db
    const a = watch(racing, [1])
    const b = watch(racing, [1])
    await Promise.all([a.pass(), b.pass()])
    expect(a.created.length + b.created.length).toBe(1)
    expect(findings[0].issueNumber).toBe(51)
  })

  it('takes over the stale findings of one head as one issue, within the cap', async () => {
    const { db, findings } = fakeDb()
    const { created, pass } = watch(db, [1, 2, 3])
    await pass()
    unfiled(findings, CLAIM_STALE_MS + 1000)
    const result = await pass()
    expect(created).toHaveLength(2)
    expect(created[1].title).toContain('3 checks fail')
    expect(result.capped).toBe(0)
    expect(findings.map((f) => f.issueNumber)).toEqual([52, 52, 52])
  })

  it('keeps the stale findings for a later pass when the cap is reached', async () => {
    const { db, findings } = fakeDb()
    await watch(db, [1, 2]).pass()
    unfiled(findings, CLAIM_STALE_MS + 1000)
    const held = watch(db, [1, 2], { maxNewIssuesPerRepository: 0 })
    const result = await held.pass()
    expect(held.created).toEqual([])
    expect(result.capped).toBe(1)
    expect(findings).toHaveLength(2)
  })
})

describe('a link that fails after the issue was opened (#883)', () => {
  it('writes the issue number again instead of opening a second issue', async () => {
    const { db, findings } = fakeDb({ failLinks: 2 })
    const { created, pass } = watch(db, [1])
    const result = await pass()
    expect(created).toHaveLength(1)
    expect(result.errors).toEqual([])
    expect(findings[0]).toMatchObject({ issueNumber: 51 })
  })

  it('writes it again for every finding of a shared issue', async () => {
    const { db, findings } = fakeDb({ failLinks: 1 })
    const { created, pass } = watch(db, [1, 2, 3])
    await pass()
    expect(created).toHaveLength(1)
    expect(findings.map((f) => f.issueNumber)).toEqual([51, 51, 51])
  })

  it('keeps the claim when every write fails, so the next pass opens no second issue', async () => {
    const { db, findings } = fakeDb({ failLinks: 99 })
    const { created, pass } = watch(db, [1])
    const result = await pass()
    expect(result.errors).toEqual([
      'paulo/app: opened https://github.com/paulo/app/issues/51 but could not record it on its finding: Connection terminated unexpectedly',
    ])
    expect(findings).toHaveLength(1)
    await pass()
    expect(created).toHaveLength(1)
  })
})
