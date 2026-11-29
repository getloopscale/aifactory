// A job of one attempt delivered again after its worker stopped: the task fails with a reason of its own, where a
// person sees it, and nothing runs again.
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { eq } from 'drizzle-orm'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { ingress, question, stageEvent, task, type TaskStage } from '../db/schema'

import { jobBackend } from './job-backend'
import { failStoppedTask, replacementKey, WORKER_STOPPED } from './job-redelivery'

const runTask = vi.fn()
const jobDeps = vi.fn(async () => ({}))
vi.mock('./job-deps', () => ({ jobDeps }))
vi.mock('./run-task', () => ({ runTask, resumeTask: vi.fn() }))

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
  await jobBackend().migrate()
})
beforeEach(async () => {
  await getPool().query(
    'truncate table loopzero_jobs, question, stage_event, task, ingress restart identity cascade',
  )
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterAll(() => getStorageManager().dispose())

let seeded = 0
async function aTask(stage: TaskStage, mergeSha?: string) {
  const db = getDb()
  const [i] = await db
    .insert(ingress)
    .values({
      deliveryId: `d-${stage}-${++seeded}`,
      event: 'issues',
      payload: {},
      outcome: 'task_created',
      code: 'issue_labeled',
      reason: 'r',
    })
    .returning({ id: ingress.id })
  const [t] = await db
    .insert(task)
    .values({
      ingressId: i!.id,
      repository: 'paulo/app',
      issueNumber: seeded,
      issueTitle: 't',
      stage,
    })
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

const claimedAt = new Date('2026-11-29T10:00:00.000Z')

/** A question of the task, answered, and claimed by a worker of `resume-task` when `claimed` is set. */
async function anAnswer(taskId: number, claimed = true) {
  const [q] = await getDb()
    .insert(question)
    .values({
      taskId,
      body: 'Should max count the ellipsis?',
      commentId: '9001',
      costUsd: 0.05,
      answer: 'Yes, count it.',
      answeredBy: 'paulo',
      answeredAt: new Date('2026-11-29T09:59:00.000Z'),
      resumedAt: claimed ? claimedAt : null,
    })
    .returning({ id: question.id })
  return q!.id
}

const resumedAtOf = async (questionId: number) =>
  (await getDb().select().from(question).where(eq(question.id, questionId)))[0]?.resumedAt

const resumeJobs = async () =>
  (
    await getPool().query<{ key: string; input: { taskId: number; questionId: number } }>(
      "select idempotency_key as key, input from loopzero_jobs where name = 'resume-task'",
    )
  ).rows

describe('a resume-task delivered a second time (#947)', () => {
  it('gives back the answer of a task its worker left waiting, and queues a resume of it', async () => {
    // The worker claimed the answer and stopped before the run recorded its first stage.
    const taskId = await aTask('waiting')
    const questionId = await anAnswer(taskId)

    await handler('../jobs/resume-task', { taskId, questionId }, 2)

    expect(await stageOf(taskId)).toBe('waiting')
    expect(await resumedAtOf(questionId)).toBeNull()
    expect(await resumeJobs()).toEqual([
      { key: replacementKey(questionId, claimedAt), input: { taskId, questionId } },
    ])
    expect(await lastEvent(taskId)).toBeUndefined()
    expect(jobDeps).not.toHaveBeenCalled()
  })

  it('leaves an older question of the task claimed and queues nothing', async () => {
    const taskId = await aTask('waiting')
    const older = await anAnswer(taskId)
    await anAnswer(taskId, false)

    await handler('../jobs/resume-task', { taskId, questionId: older }, 2)

    expect(await resumedAtOf(older)).toEqual(claimedAt)
    expect(await resumeJobs()).toEqual([])
    expect(await stageOf(taskId)).toBe('waiting')
  })

  it('leaves the question of another task claimed', async () => {
    const taskId = await aTask('waiting')
    const other = await aTask('waiting')
    const questionId = await anAnswer(other)

    await handler('../jobs/resume-task', { taskId, questionId }, 2)

    expect(await resumedAtOf(questionId)).toEqual(claimedAt)
    expect(await resumeJobs()).toEqual([])
  })

  it('fails a task whose run had left waiting, as before, and keeps its claim', async () => {
    const taskId = await aTask('build')
    const questionId = await anAnswer(taskId)

    await handler('../jobs/resume-task', { taskId, questionId }, 2)

    expect(await stageOf(taskId)).toBe('failed')
    expect((await lastEvent(taskId))?.detail).toMatchObject({ error: WORKER_STOPPED })
    expect(await resumedAtOf(questionId)).toEqual(claimedAt)
    expect(await resumeJobs()).toEqual([])
  })
})
