import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { agentRun, decision, evidence, question, review } from './schema'

// Each of these is read by task and had only its primary key (#823).
const TABLES: [string, PgTable][] = [
  ['evidence', evidence],
  ['review', review],
  ['agent_run', agentRun],
  ['decision', decision],
  ['question', question],
]

describe('the per-task index of the tables read by task', () => {
  const migration = readFileSync(join(process.cwd(), 'drizzle/0072_task_indexes.sql'), 'utf8')

  it.each(TABLES)('is declared on %s by task and id, in that order', (name, table) => {
    const index = getTableConfig(table).indexes.find((i) => i.config.name === `${name}_task_id_id`)
    expect(index?.config.columns.map((c) => (c as { name: string }).name)).toEqual([
      'task_id',
      'id',
    ])
  })

  it.each(TABLES)('is created on %s by a migration safe to run twice', (name) => {
    expect(migration).toContain(
      `CREATE INDEX IF NOT EXISTS "${name}_task_id_id" ON "${name}" USING btree ("task_id","id")`,
    )
  })

  it('is registered in the journal', () => {
    const journal = JSON.parse(
      readFileSync(join(process.cwd(), 'drizzle/meta/_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] }
    expect(journal.entries.map((e) => e.tag)).toContain('0072_task_indexes')
  })
})
