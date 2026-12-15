import { describe, expect, it } from 'vitest'

import type { Database } from '../db'
import type { pullRequestCi } from '../db/schema'
import type { GithubApp } from '../github/app'
import { FakeGithub } from '../../test/fake-github'
import {
  ciOf,
  classifyChecks,
  refreshPullRequestCi,
  TOKEN_COOLDOWN_MS,
  type DueRead,
  type PullRequestCiStore,
  type SnapshotValues,
} from './pull-request-ci'

type Snapshot = typeof pullRequestCi.$inferSelect
const URL = 'https://github.com/o/r/pull/3'
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  taskId: 1,
  pullRequestUrl: URL,
  headSha: 'abc',
  pullState: 'open',
  checks: [
    { name: 'check', state: 'passed', url: 'u1' },
    { name: 'quality', state: 'running', url: null },
  ],
  checkedAt: new Date('2026-11-27T10:00:00Z'),
  ...over,
})
const task = { pullRequestUrl: URL, headSha: 'abc' }

describe('classifyChecks', () => {
  it('reads a run that is not completed as running and a skipped one as passed', () => {
    expect(
      classifyChecks({
        checkRuns: [
          { name: 'a', status: 'in_progress', conclusion: null, url: 'x' },
          { name: 'b', status: 'completed', conclusion: 'skipped' },
          { name: 'c', status: 'completed', conclusion: 'timed_out' },
        ],
        statuses: 'pending',
        statusContexts: [
          { context: 'd', state: 'pending' },
          { context: 'e', state: 'error' },
        ],
      }),
    ).toEqual([
      { name: 'a', state: 'running', url: 'x' },
      { name: 'b', state: 'passed', url: null },
      { name: 'c', state: 'failed', url: null },
      { name: 'd', state: 'running', url: null },
      { name: 'e', state: 'failed', url: null },
    ])
  })
})

describe('ciOf', () => {
  it('counts the finished checks out of the known ones while one runs', () => {
    expect(ciOf(snapshot(), task)).toMatchObject({ state: 'running', done: 1, total: 2 })
  })

  it('names the failed checks, and failed wins over running', () => {
    const failing = snapshot({
      checks: [
        { name: 'check', state: 'failed', url: null },
        { name: 'quality', state: 'failed', url: null },
        { name: 'mutation', state: 'running', url: null },
      ],
    })
    expect(ciOf(failing, task)).toMatchObject({ state: 'failed', failed: ['check', 'quality'] })
  })

  it('says passed when every check finished well', () => {
    const passed = snapshot({ checks: [{ name: 'check', state: 'passed', url: null }] })
    expect(ciOf(passed, task)).toMatchObject({ state: 'passed', done: 1, total: 1 })
  })

  it('shows nothing without a read, without a check or without a pull request', () => {
    expect(ciOf(undefined, task)).toBeNull()
    expect(ciOf(snapshot({ checks: [] }), task)).toBeNull()
    expect(ciOf(snapshot(), { pullRequestUrl: null, headSha: 'abc' })).toBeNull()
  })

  it('never shows a read of another commit or another pull request', () => {
    expect(ciOf(snapshot(), { ...task, headSha: 'def' })).toBeNull()
    expect(
      ciOf(snapshot(), { ...task, pullRequestUrl: 'https://github.com/o/r/pull/4' }),
    ).toBeNull()
  })

  it('shows no running check once the pull request is merged or closed', () => {
    for (const pullState of ['merged', 'closed'] as const) {
      expect(ciOf(snapshot({ pullState }), task)).toMatchObject({
        state: 'passed',
        done: 1,
        total: 1,
      })
      expect(
        ciOf(snapshot({ pullState, checks: [{ name: 'q', state: 'running', url: null }] }), task),
      ).toBeNull()
    }
  })
})

/** The store's rules in memory: tried longest ago first, never tried before that, a cooling repository left out. */
function memoryStore(tasks: DueRead[]) {
  const attempts = new Map<number, number>()
  const cooldowns = new Map<string, Date>()
  const saved = new Map<number, SnapshotValues>()
  const store: PullRequestCiStore = {
    due: async (now, limit) =>
      tasks
        .filter((t) => !(cooldowns.get(t.repository)! > now))
        .sort(
          (a, b) =>
            (attempts.get(a.id) ?? -Infinity) - (attempts.get(b.id) ?? -Infinity) || a.id - b.id,
        )
        .slice(0, limit),
    attempted: async (ids, at) => {
      for (const id of ids) attempts.set(id, Math.max(attempts.get(id) ?? 0, at.getTime()))
    },
    save: async (values) => {
      saved.set(values.taskId, values)
    },
    coolDown: async (repository, until) => {
      cooldowns.set(repository, until)
    },
  }
  return { store, saved, cooldowns }
}

describe('refreshPullRequestCi', () => {
  const READABLE = 'o/readable'
  const due = (id: number, repository: string): DueRead => ({
    id,
    repository,
    url: `https://github.com/${repository}/pull/${id}`,
  })
  const setup = (tasks: DueRead[], refuse: (repo: string) => boolean = () => false) => {
    const api = new FakeGithub()
    for (const t of tasks) {
      if (t.repository !== READABLE) continue
      api.repo(READABLE).pullRequest({
        number: t.id,
        url: t.url!,
        headRef: `factory/${t.id}`,
        baseRef: 'workspace',
        headSha: `sha${t.id}`,
        autoMerge: false,
        mergeableState: 'blocked',
      })
    }
    const asked: string[] = []
    const github = {
      installationToken: async (repo: string) => {
        asked.push(repo)
        if (refuse(repo)) throw new Error(`the GitHub App is not installed on ${repo}`)
        return { token: 't', expiresAt: new Date() }
      },
    } as unknown as GithubApp
    const memory = memoryStore(tasks)
    let clock = Date.parse('2026-12-15T10:00:00Z')
    const pass = (at?: number) => {
      clock = at ?? clock + 120_000
      return refreshPullRequestCi({
        db: {} as Database,
        github,
        api,
        store: memory.store,
        now: () => new Date(clock),
      })
    }
    return { ...memory, api, asked, pass }
  }

  it('reaches a readable task behind 41 unreadable ones within two passes', async () => {
    const tasks = [...Array.from({ length: 41 }, (_, i) => due(i + 1, 'o/gone')), due(42, READABLE)]
    const { saved, pass } = setup(tasks)
    const first = await pass()
    expect(first.read).toBe(0)
    expect(first.errors).toHaveLength(40)
    const second = await pass()
    expect(second.read).toBe(1)
    expect(saved.get(42)).toMatchObject({ headSha: 'sha42', pullState: 'open' })
  })

  it('asks for one token per repository in a pass, and keeps reading with it', async () => {
    const tasks = [due(1, READABLE), due(2, READABLE), due(3, 'o/gone'), due(4, 'o/gone')]
    const { asked, pass } = setup(tasks, (repo) => repo === 'o/gone')
    const result = await pass()
    expect(asked).toEqual([READABLE, 'o/gone'])
    expect(result.read).toBe(2)
    expect(result.errors).toEqual(['o/gone: the GitHub App is not installed on o/gone'])
  })

  it('leaves a repository whose token was refused alone until its cooldown ends', async () => {
    const start = Date.parse('2026-12-15T10:00:00Z')
    const { asked, cooldowns, pass } = setup([due(1, 'o/gone')], () => true)
    await pass(start)
    expect(cooldowns.get('o/gone')).toEqual(new Date(start + TOKEN_COOLDOWN_MS))
    await pass(start + TOKEN_COOLDOWN_MS - 1)
    expect(asked).toEqual(['o/gone'])
    await pass(start + TOKEN_COOLDOWN_MS)
    expect(asked).toEqual(['o/gone', 'o/gone'])
  })

  it('keeps what was stored when a read fails', async () => {
    const { saved, api, pass } = setup([due(1, READABLE)])
    await pass()
    const before = saved.get(1)
    api.fail('readPullRequest', new Error('502'))
    const result = await pass()
    expect(result.errors).toEqual([`${READABLE}#1: 502`])
    expect(saved.get(1)).toBe(before)
  })
})
