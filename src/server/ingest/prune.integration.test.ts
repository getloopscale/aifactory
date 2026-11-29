import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { ingress, task } from '../db/schema'

import { pruneIgnored } from './prune'

const NOW = new Date('2026-11-29T12:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000)

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query('truncate table task, ingress restart identity cascade')
})
afterAll(() => getStorageManager().dispose())

async function delivery(
  deliveryId: string,
  outcome: 'task_created' | 'task_exists' | 'ignored' | 'routed',
  ageHours: number,
): Promise<number> {
  const [row] = await getDb()
    .insert(ingress)
    .values({
      deliveryId,
      event: 'issues',
      payload: { big: 'x' },
      outcome,
      code: 'c',
      reason: 'r',
      receivedAt: hoursAgo(ageHours),
    })
    .returning({ id: ingress.id })
  return row.id
}

const left = async () =>
  (await getDb().select({ id: ingress.deliveryId }).from(ingress)).map((r) => r.id).sort()

describe('pruneIgnored', () => {
  it('deletes an old ignored delivery and keeps a taken, a routed and a recent ignored one', async () => {
    await delivery('old-ignored', 'ignored', 73)
    await delivery('recent-ignored', 'ignored', 71)
    const taken = await delivery('old-taken', 'task_created', 500)
    await delivery('old-exists', 'task_exists', 500)
    await delivery('old-routed', 'routed', 500)
    await getDb()
      .insert(task)
      .values({ ingressId: taken, repository: 'paulo/app', issueNumber: 1, issueTitle: 'T' })

    expect(await pruneIgnored(getDb(), NOW)).toBe(1)
    expect(await left()).toEqual(['old-exists', 'old-routed', 'old-taken', 'recent-ignored'])
  })

  it('keeps an old ignored delivery that a task still names', async () => {
    const id = await delivery('named', 'ignored', 200)
    await getDb()
      .insert(task)
      .values({ ingressId: id, repository: 'paulo/app', issueNumber: 2, issueTitle: 'T' })

    expect(await pruneIgnored(getDb(), NOW)).toBe(0)
    expect(await left()).toEqual(['named'])
  })
})
