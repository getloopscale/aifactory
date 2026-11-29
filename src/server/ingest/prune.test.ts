import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import type { Database } from '../db'
import { CATCH_UP_WINDOW_MS } from '../factory/catch-up'

import { ignoredCutoff, prunable, pruneIgnored } from './prune'

const NOW = new Date('2026-11-29T12:00:00Z')

describe('the pruning of ignored deliveries', () => {
  it('keeps them for the catch-up window', () => {
    expect(ignoredCutoff(NOW).getTime()).toBe(NOW.getTime() - CATCH_UP_WINDOW_MS)
    expect(ignoredCutoff(NOW).toISOString()).toBe('2026-11-26T12:00:00.000Z')
  })

  it('deletes only ignored rows older than the cutoff that no task names', () => {
    const query = new PgDialect().sqlToQuery(prunable(ignoredCutoff(NOW))!)
    expect(query.sql).toContain('"ingress"."outcome" = $1')
    expect(query.sql).toContain('"ingress"."received_at" < $2')
    expect(query.sql).toContain(
      'not exists (select 1 from "task" where "task"."ingress_id" = "ingress"."id")',
    )
    expect(query.params).toEqual(['ignored', ignoredCutoff(NOW).toISOString()])
  })

  it('answers how many rows it deleted', async () => {
    const db = {
      delete: () => ({ where: () => ({ returning: async () => [{ id: 1 }, { id: 2 }] }) }),
    } as unknown as Database
    expect(await pruneIgnored(db, NOW)).toBe(2)
  })
})
