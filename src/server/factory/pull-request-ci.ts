import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'

import type { Database } from '../db'
import {
  pullRequestCi,
  pullRequestCiAttempt,
  pullRequestCiCooldown,
  repository,
  task,
} from '../db/schema'
import type { GithubApp } from '../github/app'
import type { CommitChecks, GithubApi } from '../github/pulls'
import type { CiState, PullRequestCi } from '../../shared/panel'
import { errorMessage } from './error-message'

export type StoredCheck = { name: string; state: CiState; url: string | null }

/** The most pull requests one pass reads: the ones read longest ago go first, so every one gets its turn. */
const PER_PASS = 40

const PASSING = new Set(['success', 'neutral', 'skipped'])

/** A check run or a commit status as running, passed or failed. A run that is not completed is running. */
export function classifyChecks(checks: CommitChecks): StoredCheck[] {
  const runs = checks.checkRuns.map((r): StoredCheck => {
    const state: CiState =
      r.status !== 'completed'
        ? 'running'
        : r.conclusion !== null && PASSING.has(r.conclusion)
          ? 'passed'
          : 'failed'
    return { name: r.name, state, url: r.url || null }
  })
  const statuses = (checks.statusContexts ?? []).map((s): StoredCheck => {
    const state: CiState =
      s.state === 'pending' ? 'running' : s.state === 'success' ? 'passed' : 'failed'
    return { name: s.context, state, url: null }
  })
  return [...runs, ...statuses]
}

type Snapshot = typeof pullRequestCi.$inferSelect

/**
 * What the board shows of a stored read, or null when it says nothing about the task's pull request now:
 * it was read from another pull request or another commit than the task's, or it holds no check. A pull
 * request that is merged or closed has no running check, whatever its last read saw.
 */
export function ciOf(
  snapshot: Snapshot | undefined,
  row: { pullRequestUrl: string | null; headSha: string | null },
): PullRequestCi | null {
  if (!snapshot || row.pullRequestUrl === null) return null
  if (snapshot.pullRequestUrl !== row.pullRequestUrl) return null
  if (row.headSha !== null && snapshot.headSha !== row.headSha) return null
  const checks = snapshot.checks.filter(
    (c) => snapshot.pullState === 'open' || c.state !== 'running',
  )
  if (checks.length === 0) return null
  const failed = checks.filter((c) => c.state === 'failed').map((c) => c.name)
  const running = checks.filter((c) => c.state === 'running').length
  return {
    state: failed.length > 0 ? 'failed' : running > 0 ? 'running' : 'passed',
    done: checks.length - running,
    total: checks.length,
    failed,
    checks,
  }
}

export type PullRequestCiDeps = {
  db: Database
  github: GithubApp
  api: GithubApi
  now?: () => Date
}

/** How long a repository whose installation token was refused is left out of the pass (#1144). */
export const TOKEN_COOLDOWN_MS = 15 * 60_000

export type DueRead = { id: number; repository: string; url: string | null }
export type SnapshotValues = typeof pullRequestCi.$inferInsert

/** What a pass reads and writes in the database, apart so the pass can be tested without one. */
export type PullRequestCiStore = {
  due(now: Date, limit: number): Promise<DueRead[]>
  attempted(ids: number[], at: Date): Promise<void>
  save(values: SnapshotValues): Promise<void>
  coolDown(repository: string, until: Date): Promise<void>
}

/**
 * The tasks whose pull request is open or was never read, in an enabled repository that is not cooling down
 * after a refused token, tried longest ago first: a read that fails goes behind the others (#1144).
 */
export function pullRequestCiStore(db: Database): PullRequestCiStore {
  return {
    due: (now, limit) =>
      db
        .select({ id: task.id, repository: task.repository, url: task.pullRequestUrl })
        .from(task)
        .innerJoin(
          repository,
          and(eq(repository.fullName, task.repository), eq(repository.enabled, true)),
        )
        .leftJoin(pullRequestCi, eq(pullRequestCi.taskId, task.id))
        .leftJoin(pullRequestCiAttempt, eq(pullRequestCiAttempt.taskId, task.id))
        .leftJoin(pullRequestCiCooldown, eq(pullRequestCiCooldown.repository, task.repository))
        .where(
          and(
            isNotNull(task.pullRequestUrl),
            or(isNull(pullRequestCiCooldown.retryAt), lte(pullRequestCiCooldown.retryAt, now)),
            or(
              isNull(pullRequestCi.taskId),
              eq(pullRequestCi.pullState, 'open'),
              sql`${pullRequestCi.pullRequestUrl} is distinct from ${task.pullRequestUrl}`,
            ),
          ),
        )
        .orderBy(sql`${pullRequestCiAttempt.attemptedAt} asc nulls first`, asc(task.id))
        .limit(limit),
    attempted: async (ids, at) => {
      if (ids.length === 0) return
      await db
        .insert(pullRequestCiAttempt)
        .values(ids.map((taskId) => ({ taskId, attemptedAt: at })))
        .onConflictDoUpdate({
          target: pullRequestCiAttempt.taskId,
          set: {
            attemptedAt: sql`greatest(${pullRequestCiAttempt.attemptedAt}, excluded.attempted_at)`,
          },
        })
    },
    save: async (values) => {
      await db
        .insert(pullRequestCi)
        .values(values)
        .onConflictDoUpdate({
          target: pullRequestCi.taskId,
          set: values,
          setWhere: sql`${pullRequestCi.checkedAt} <= excluded.checked_at`,
        })
    },
    coolDown: async (name, until) => {
      await db
        .insert(pullRequestCiCooldown)
        .values({ repository: name, retryAt: until })
        .onConflictDoUpdate({
          target: pullRequestCiCooldown.repository,
          set: { retryAt: sql`greatest(${pullRequestCiCooldown.retryAt}, excluded.retry_at)` },
        })
    },
  }
}

/**
 * Reads the GitHub checks of the pull request's head for the due tasks and stores them. Every task taken is
 * marked tried first, so one whose read fails goes behind the others on the next pass. A read that began
 * before the stored one never replaces it, and one that fails keeps what was stored. The pass asks for one
 * installation token per repository; a repository whose token is refused is left out for `TOKEN_COOLDOWN_MS`.
 */
export async function refreshPullRequestCi(
  deps: PullRequestCiDeps & { store?: PullRequestCiStore },
): Promise<{ read: number; errors: string[] }> {
  const store = deps.store ?? pullRequestCiStore(deps.db)
  const now = deps.now ?? (() => new Date())
  const passStart = now()
  const rows = await store.due(passStart, PER_PASS)
  await store.attempted(
    rows.map((r) => r.id),
    passStart,
  )
  const tokens = new Map<string, string>()
  const refused = new Set<string>()
  let read = 0
  const errors: string[] = []
  for (const row of rows) {
    const found = /\/pull\/(\d+)$/.exec(row.url ?? '')
    if (!found || row.url === null || refused.has(row.repository)) continue
    const began = now()
    let token = tokens.get(row.repository)
    if (token === undefined) {
      try {
        token = (await deps.github.installationToken(row.repository)).token
        tokens.set(row.repository, token)
      } catch (error) {
        refused.add(row.repository)
        errors.push(`${row.repository}: ${errorMessage(error)}`)
        await store.coolDown(row.repository, new Date(passStart.getTime() + TOKEN_COOLDOWN_MS))
        continue
      }
    }
    try {
      const pull = await deps.api.readPullRequest(row.repository, token, Number(found[1]))
      const checks = classifyChecks(
        await deps.api.commitChecks(row.repository, token, pull.headSha),
      )
      await store.save({
        taskId: row.id,
        pullRequestUrl: row.url,
        headSha: pull.headSha,
        pullState: pull.merged ? ('merged' as const) : pull.state,
        checks,
        checkedAt: began,
      })
      read += 1
    } catch (error) {
      errors.push(`${row.repository}#${row.id}: ${errorMessage(error)}`)
    }
  }
  return { read, errors }
}

/** The stored reads of the given tasks, for the board's batched query. */
export async function readPullRequestCi(
  db: Database,
  ids: number[],
): Promise<Map<number, Snapshot>> {
  if (ids.length === 0) return new Map()
  const rows = await db.select().from(pullRequestCi).where(inArray(pullRequestCi.taskId, ids))
  return new Map(rows.map((r) => [r.taskId, r]))
}
