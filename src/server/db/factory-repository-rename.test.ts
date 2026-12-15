import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import * as schema from './schema'

// The factory's own repository was renamed on GitHub (#1172): every column that keeps a repository's full name
// must take the new one, including the columns of a table added after the migration was written.
const MIGRATION = 'drizzle/0081_factory_repository_renamed.sql'
const OLD = `'getloopscale/' || 'aifactory'`
const NEW = `'getloopscale/loopfactory'`

/** Columns that hold another repository than the factory's (the knowledge base), so they are not renamed. */
const NOT_THE_FACTORY = new Set(['knowledge_repository'])

function repositoryColumns(): [string, string][] {
  return (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => is(value, PgTable))
    .flatMap((table) => {
      const { name, columns } = getTableConfig(table)
      return columns
        .map((c) => c.name)
        .filter((c) => c === 'full_name' || c.endsWith('repository'))
        .filter((c) => !NOT_THE_FACTORY.has(c))
        .map((c): [string, string] => [name, c])
    })
}

describe('the migration that renames the factory repository', () => {
  const migration = readFileSync(join(process.cwd(), MIGRATION), 'utf8')

  it('finds the columns it must rename, the new tables among them', () => {
    const tables = repositoryColumns().map(([table]) => table)
    expect(tables).toEqual(
      expect.arrayContaining(['repository', 'task', 'dogfood_round', 'code_session', 'watch']),
    )
  })

  it.each(repositoryColumns())('renames %s.%s', (table, column) => {
    expect(migration).toContain(
      `UPDATE "${table}" SET "${column}" = ${NEW} WHERE "${column}" = ${OLD};`,
    )
  })

  it('renames setting keys and values, and the identifier a person reads', () => {
    expect(migration).toMatch(/UPDATE "setting" SET "key" = regexp_replace/)
    expect(migration).toMatch(/UPDATE "setting" SET "value" = regexp_replace/)
    expect(migration).toMatch(/UPDATE "task" SET "display_identifier"/)
  })

  it('never spells the old name whole, so it is found only where history keeps it', () => {
    expect(migration).not.toContain(['getloopscale', 'aifactory'].join('/'))
  })

  it('is registered in the journal', () => {
    const journal = JSON.parse(
      readFileSync(join(process.cwd(), 'drizzle/meta/_journal.json'), 'utf8'),
    ) as { entries: { idx: number; tag: string }[] }
    const last = journal.entries.at(-1)
    expect(last?.tag).toBe('0081_factory_repository_renamed')
    expect(last?.idx).toBe(journal.entries.length - 1)
  })
})
