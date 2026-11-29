import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storageFromUrl } from './config'
import { getDb, readDatabaseUrl } from './index'

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})

afterAll(async () => {
  await getStorageManager().dispose()
})

describe('the database the factory runs on', () => {
  // JIT compiled the board's card query on every poll: 7.6 of its 8.3 seconds (2026-11-19).
  it('runs a new connection without JIT', async () => {
    const fresh = new pg.Client({ connectionString: readDatabaseUrl() })
    await fresh.connect()
    try {
      const { rows } = await fresh.query<{ jit: string }>('show jit')
      expect(rows[0].jit).toBe('off')
    } finally {
      await fresh.end()
    }
  })

  it('has an index on the task and the order of its events', async () => {
    const fresh = new pg.Client({ connectionString: readDatabaseUrl() })
    await fresh.connect()
    try {
      const { rows } = await fresh.query<{ indexdef: string }>(
        "select indexdef from pg_indexes where indexname = 'stage_event_task_id_id'",
      )
      expect(rows.map((r) => r.indexdef)).toEqual([
        'CREATE INDEX stage_event_task_id_id ON public.stage_event USING btree (task_id, id)',
      ])
    } finally {
      await fresh.end()
    }
  })

  // A per-task read of these went through every row of the table (#823). On a test database the tables are
  // nearly empty and the planner would scan them anyway, so the scan is priced out to show the index serves it.
  // The task is one no suite creates: the suites before this one leave rows of task 1 behind, and once the table's
  // statistics say most rows belong to it, walking the primary key backwards is the cheaper plan for that task.
  it.each(['evidence', 'review'])('reads %s of one task through its task index', async (table) => {
    const fresh = new pg.Client({ connectionString: readDatabaseUrl() })
    await fresh.connect()
    try {
      await fresh.query('begin')
      await fresh.query('set local enable_seqscan = off')
      const { rows } = await fresh.query<{ 'QUERY PLAN': string }>(
        `explain select * from ${table} where task_id = -1 order by id desc`,
      )
      await fresh.query('rollback')
      expect(rows.map((r) => r['QUERY PLAN']).join('\n')).toContain(`${table}_task_id_id`)
    } finally {
      await fresh.end()
    }
  })
})
