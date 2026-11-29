import { beforeEach, describe, expect, it, vi } from 'vitest'

import { coordinate, recordedNow, type CoordinatorDeps } from './coordinate'
import type { RecordedAction } from './decide'
import type { TaskException } from './exceptions'

/** The `coordinator_action` rows of the passes below, as `record` in `apply.ts` inserts them. */
const rows: (RecordedAction & { taskId: number })[] = []

vi.mock('./exception-facts', () => ({
  readExceptionFacts: async () => [{}],
  readRecordedActions: async (_db: unknown, ids: number[]) =>
    new Map(
      ids.map((id) => [
        id,
        rows.filter((r) => r.taskId === id).map(({ taskId: _, ...row }) => row),
      ]),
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
vi.mock('./queue-hold', () => ({ maintainHolds: async () => [] }))
vi.mock('../line/incident', () => ({ holdingLines: async () => new Map() }))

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
  })

  /** A database that answers the task's repository and keeps what is inserted. */
  const db = {
    select: () => ({
      from: () => ({ where: async () => [{ id: 7, repository: 'getloopscale/aifactory' }] }),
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
