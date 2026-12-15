import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getStorageManager } from 'loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { inboxAlerts } from '../panel/queries'

import { readRefusals, settingStore } from './assist-provider'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 12, 8, minute))

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query('truncate table setting')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterAll(() => getStorageManager().dispose())

describe('the refusals every process reads (#1137)', () => {
  it('keeps one per provider, and an answer clears only its own provider', async () => {
    const store = settingStore()
    await store.refused('anthropic', at(0), 'credit')
    await store.refused('openrouter', at(1), 'auth')
    await store.refused('openrouter', at(5), 'auth')

    expect(await readRefusals(getDb())).toEqual([
      {
        provider: 'anthropic',
        reason: 'credit',
        since: at(0).toISOString(),
        lastAt: at(0).toISOString(),
      },
      {
        provider: 'openrouter',
        reason: 'auth',
        since: at(1).toISOString(),
        lastAt: at(5).toISOString(),
      },
    ])
    // Only the refused key reaches the inbox.
    expect((await inboxAlerts(getDb())).map((a) => a.provider)).toEqual(['openrouter'])

    await store.accepted('anthropic', at(10))
    expect((await readRefusals(getDb())).map((r) => r.provider)).toEqual(['openrouter'])

    // A call that started before the latest refusal does not clear it.
    await store.accepted('openrouter', at(3))
    expect((await readRefusals(getDb())).map((r) => r.provider)).toEqual(['openrouter'])
    await store.accepted('openrouter', at(6))
    expect(await readRefusals(getDb())).toEqual([])
    expect(await inboxAlerts(getDb())).toEqual([])
  })
})
