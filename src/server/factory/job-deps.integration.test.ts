// A job whose configuration does not load fails its task only from the stages a job starts from (#946): the
// write goes to the database, so a released task is shown to stay released, not only the list of stages.
import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { ingress, stageEvent, task, type TaskStage } from '../db/schema'

vi.mock('./settings', () => ({ effectiveEnv: async () => ({}) }))
vi.mock('./deps', () => ({
  factoryDeps: () => {
    throw new Error('FACTORY_AGENT is not set')
  },
}))

import { jobDeps } from './job-deps'

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query('truncate table stage_event, task, ingress restart identity cascade')
})
afterAll(() => getStorageManager().dispose())

async function seedTask(stage: TaskStage): Promise<number> {
  const [i] = await getDb()
    .insert(ingress)
    .values({
      deliveryId: `jd-${stage}`,
      event: 'issues',
      payload: {},
      outcome: 'task_created',
      code: 'issue_labeled',
      reason: 'r',
    })
    .returning({ id: ingress.id })
  const [t] = await getDb()
    .insert(task)
    .values({ ingressId: i.id, repository: 'paulo/app', issueNumber: 1, issueTitle: 'x', stage })
    .returning({ id: task.id })
  return t.id
}

const stageOf = async (id: number) =>
  (await getDb().select({ stage: task.stage }).from(task).where(eq(task.id, id)))[0].stage
const eventsOf = async (id: number) =>
  (await getDb().select().from(stageEvent).where(eq(stageEvent.taskId, id))).map((e) => e.stage)

describe('jobDeps against the database', () => {
  it('fails a task in intake when the configuration does not load', async () => {
    const id = await seedTask('intake')
    await expect(jobDeps(id)).rejects.toThrow('FACTORY_AGENT is not set')
    expect(await stageOf(id)).toBe('failed')
    expect(await eventsOf(id)).toEqual(['failed'])
  })

  it.each(['released', 'done', 'cancelled', 'handoff'] as const)(
    'leaves a %s task as it is when the conversation job fails to load its configuration',
    async (stage) => {
      const id = await seedTask(stage)
      await expect(jobDeps(id)).rejects.toThrow('FACTORY_AGENT is not set')
      expect(await stageOf(id)).toBe(stage)
      expect(await eventsOf(id)).toEqual([])
    },
  )
})
