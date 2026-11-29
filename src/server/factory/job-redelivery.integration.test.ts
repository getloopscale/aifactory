// A job of one attempt delivered again after its worker stopped: the task fails with a reason of its own, where a
// person sees it, and nothing runs again.
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { eq } from 'drizzle-orm'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { ingress, stageEvent, task, type TaskStage } from '../db/schema'

import { failStoppedTask, WORKER_STOPPED } from './job-redelivery'

const runTask = vi.fn()
const jobDeps = vi.fn(async () => ({}))
vi.mock('./job-deps', () => ({ jobDeps }))
vi.mock('./run-task', () => ({ runTask, resumeTask: vi.fn() }))

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query('truncate table stage_event, task, ingress restart identity cascade')
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterAll(() => getStorageManager().dispose())

async function aTask(stage: TaskStage, mergeSha?: string) {
  const db = getDb()
  const [i] = await db
    .insert(ingress)
    .values({
      deliveryId: `d-${stage}`,
      event: 'issues',
      payload: {},
      outcome: 'task_created',
      code: 'issue_labeled',
      reason: 'r',
    })
    .returning({ id: ingress.id })
  const [t] = await db
    .insert(task)
    .values({ ingressId: i!.id, repository: 'paulo/app', issueNumber: 1, issueTitle: 't', stage })
    .returning({ id: task.id })
  if (mergeSha) {
    await db.insert(stageEvent).values({ taskId: t!.id, stage: 'merge', detail: { sha: mergeSha } })
  }
  return t!.id
}

const stageOf = async (taskId: number) =>
  (await getDb().select({ stage: task.stage }).from(task).where(eq(task.id, taskId)))[0]?.stage

const lastEvent = async (taskId: number) => {
  const events = await getDb().select().from(stageEvent).where(eq(stageEvent.taskId, taskId))
  return events.at(-1)
}

const handler = async (module: string, input: Record<string, unknown>, attempt: number) => {
  const job = (await import(module)).default
  await job.handler({ input, signal: undefined, extendLease: async () => {}, attempt })
}

describe('a run-task delivered a second time', () => {
  it('fails the task with the reason of its own and starts nothing', async () => {
    const taskId = await aTask('build')

    await handler('../jobs/run-task', { taskId }, 2)

    expect(await stageOf(taskId)).toBe('failed')
    expect((await lastEvent(taskId))?.detail).toMatchObject({
      failedAt: 'build',
      error: WORKER_STOPPED,
      job: 'run-task',
      attempt: 2,
    })
    expect(jobDeps).not.toHaveBeenCalled()
    expect(runTask).not.toHaveBeenCalled()
  })

  it('leaves a task whose run already ended as it is', async () => {
    const taskId = await aTask('done')

    await handler('../jobs/run-task', { taskId }, 2)

    expect(await stageOf(taskId)).toBe('done')
    expect(await lastEvent(taskId)).toBeUndefined()
  })
})

describe('a merge-task delivered a second time', () => {
  it('fails a task left at its pull request, for a person, instead of acknowledging it', async () => {
    const taskId = await aTask('pr', 'abc1234')

    await handler('../jobs/merge-task', { taskId, sha: 'abc1234' }, 2)

    expect(await stageOf(taskId)).toBe('failed')
    expect((await lastEvent(taskId))?.detail).toMatchObject({
      failedAt: 'pr',
      error: WORKER_STOPPED,
      job: 'merge-task',
    })
    expect(jobDeps).not.toHaveBeenCalled()
  })

  it('leaves the merge of another commit alone', async () => {
    const taskId = await aTask('merge', 'def5678')

    const ended = await failStoppedTask(getDb(), taskId, {
      job: 'merge-task',
      attempt: 2,
      event: 'merge_stopped',
      sha: 'abc1234',
    })

    expect(ended).toEqual({
      status: 'skipped',
      reason: 'the merge the task waits for is of def5678, not abc1234',
    })
    expect(await stageOf(taskId)).toBe('merge')
  })
})
