import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { coordinate, recordedNow, type CoordinatorDeps } from './coordinate'
import type { RecordedAction } from './decide'
import type { TaskException } from './exceptions'

/** The `coordinator_action` rows of the passes below, as `record` in `apply.ts` inserts them. */
const rows: (RecordedAction & { taskId: number })[] = []

const calls = vi.hoisted(() => [] as string[])
/** Whether the read of the exceptions fails, as the holds of a pass need it to. */
const read = vi.hoisted(() => ({ fails: true }))
vi.mock('./queue-hold', () => ({
  maintainHolds: vi.fn(async () => {
    calls.push('maintainHolds')
    return []
  }),
}))
vi.mock('./exception-facts', () => ({
  readExceptionFacts: vi.fn(async () => {
    calls.push('readExceptionFacts')
    if (read.fails) throw new Error('connection reset')
    return [{}]
  }),
  readRecordedActions: vi.fn(
    async (_db: unknown, ids: number[]) =>
      new Map(
        ids.map((id) => [
          id,
          rows.filter((r) => r.taskId === id).map(({ taskId: _, ...row }) => row),
        ]),
      ),
  ),
}))
vi.mock('./exceptions', () => ({
  recognise: (): TaskException[] => [
    { taskId: 7, kind: 'security', head: 'abc1234@3', evidence: 'the audit of workspace is red' },
  ],
}))
vi.mock('./release-facts', () => ({ readReleaseFacts: async () => [] }))
vi.mock('./queue-facts', () => ({
  readQueueFacts: async () => [],
  readCurrentReasons: async () => new Map(),
}))
vi.mock('../line/incident', () => ({ holdingLines: async () => new Map() }))
vi.mock('../db', () => ({ getDb: () => ({}) }))
vi.mock('../panel/deps', () => ({
  actionDeps: () => {
    throw new Error('no GitHub App configured')
  },
}))
afterEach(() => {
  calls.length = 0
  read.fails = true
  vi.unstubAllEnvs()
})

const exception = { taskId: 1, kind: 'failure', head: 'abc@9', evidence: 'e' } as TaskException
const at = new Date('2026-11-29T00:00:00Z')

describe('recordedNow', () => {
  it('keeps that the unblocker proposed the action, so the same pass counts it', () => {
    expect(
      recordedNow(exception, { action: 'send_back', reason: 'r', by: 'unblocker' }, 'applied', at),
    ).toEqual({
      exceptionKind: 'failure',
      headSha: 'abc@9',
      action: 'send_back',
      outcome: 'applied',
      at,
      by: 'unblocker',
    })
  })

  it('records no origin for a decision of the coordinator', () => {
    expect(
      recordedNow(exception, { action: 'escalate', reason: 'r' }, 'applied', at),
    ).not.toHaveProperty('by')
  })
})

describe('a security exception that waits for a fix upstream, over several passes', () => {
  beforeEach(() => {
    rows.length = 0
    read.fails = false
  })

  /** A database that answers the task's repository and keeps what is inserted. */
  const db = {
    select: () => ({
      from: () => ({ where: async () => [{ id: 7, repository: 'getloopscale/loopfactory' }] }),
    }),
    insert: () => ({
      values: (row: RecordedAction & { taskId: number }) => ({
        onConflictDoNothing: async () => {
          rows.push(row)
        },
      }),
    }),
  }

  it('asks the judge once and records one action in three passes', async () => {
    const judge = vi.fn(async () => ({
      response:
        '{"action":"wait_upstream","advisory":"GHSA-fc5q-39xc-vjpf","tracked":"https://t/1","reason":"no fix yet"}',
      cost: 0.01,
    }))
    const deps = { db, judge, now: () => at } as unknown as CoordinatorDeps
    const passes = []
    for (let pass = 0; pass < 3; pass++) passes.push(await coordinate(deps, 'auto'))
    expect(judge).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      exceptionKind: 'security',
      action: 'wait',
      outcome: 'deferred',
    })
    expect(passes.map((p) => p.deferred)).toEqual([1, 0, 0])
  })
})

describe('the holds of a pass', () => {
  // The cron module pulls in most of the server, so its first import can take seconds on a loaded host. Imported
  // inside a case, it timed the case out, and that case's handler then ran during the next one, which saw
  // `maintainHolds` twice (#1105). It is imported once here, and each case starts with no calls.
  let handler: () => Promise<unknown>
  beforeAll(async () => {
    const cron = (await import('../crons/coordinate')).default
    handler = (cron as unknown as { handler: () => Promise<unknown> }).handler
  }, 60_000)
  beforeEach(() => {
    calls.length = 0
  })

  it('are kept before the exceptions are read, so a failed read does not keep them', async () => {
    await expect(coordinate({ db: {} } as CoordinatorDeps, 'auto')).rejects.toThrow(
      'connection reset',
    )
    expect(calls).toEqual(['maintainHolds', 'readExceptionFacts'])
  })

  it('are kept with the coordinator off, and nothing else is read', async () => {
    await coordinate({ db: {} } as CoordinatorDeps, 'off')
    expect(calls).toEqual(['maintainHolds'])
  })

  it.each(['off', 'auto'])(
    'are kept by the cron with the mode %s, even without a configuration',
    async (mode) => {
      vi.stubEnv('FACTORY_COORDINATOR_MODE', mode)
      vi.stubEnv('FACTORY_REVIEW_PATTERN_MODE', 'off')
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      await handler()
      expect(calls).toEqual(['maintainHolds'])
    },
  )
})
