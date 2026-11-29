import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import type { Database } from '../db'
import type { CreatedIssue } from '../github/issues-api'

import { UNFINISHED_CLAIM_MS, fileOnce } from './file-once'

type Row = {
  id: number
  signature: string
  repository: string
  issueNumber: number | null
  filedAt: Date
}

const COLUMNS: Record<string, keyof Row> = {
  id: 'id',
  signature: 'signature',
  repository: 'repository',
  issue_number: 'issueNumber',
  filed_at: 'filedAt',
}

const dialect = new PgDialect()

function comparable(value: unknown): unknown {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) return Date.parse(value)
  return value
}

/** Evaluates the `and` of `=`, `<` and `is null` that `fileOnce` writes, against one row. */
function matches(where: SQL, row: Row): boolean {
  const { sql, params } = dialect.sqlToQuery(where)
  return sql
    .replace(/^\(|\)$/g, '')
    .split(' and ')
    .every((term) => {
      const found = /^"failure_signature"\."(\w+)" (?:(is null)|(=|<) \$(\d+))$/.exec(term)
      if (!found) throw new Error(`the fake cannot read ${term}`)
      const [, column, isNull, op, index] = found
      const value = comparable(row[COLUMNS[column]])
      if (isNull) return value === null
      const param = comparable(params[Number(index) - 1])
      return op === '=' ? value === param : (value as number) < (param as number)
    })
}

/** A `failure_signature` table, unique on signature and repository, that answers the queries of `fileOnce`. */
function fakeDb(rows: Row[] = []) {
  let next = rows.length + 1
  const pick = (where: SQL) => rows.filter((row) => matches(where, row))
  const db = {
    insert: () => ({
      values: (v: { signature: string; repository: string; filedAt: Date }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (rows.some((r) => r.signature === v.signature && r.repository === v.repository))
              return []
            const row = { id: next++, issueNumber: null, ...v }
            rows.push(row)
            return [{ id: row.id }]
          },
        }),
      }),
    }),
    select: () => ({ from: () => ({ where: async (where: SQL) => pick(where) }) }),
    update: () => ({
      set: (values: Partial<Row>) => ({
        where: (where: SQL) => {
          const apply = async () => {
            const hit = pick(where)
            for (const row of hit) Object.assign(row, values)
            return hit.map((row) => ({ id: row.id }))
          }
          return { returning: apply, then: (ok: () => void) => apply().then(ok) }
        },
      }),
    }),
    delete: () => ({
      where: async (where: SQL) => {
        for (const row of pick(where)) rows.splice(rows.indexOf(row), 1)
      },
    }),
  } as unknown as Database
  return { db, rows }
}

const now = new Date('2026-11-29T12:00:00Z')
const claim = { signature: 'base_red:abc', repository: 'acme/app', now }
const issue = (number: number) => ({ number }) as CreatedIssue
const unfinished = (ageMs: number, issueNumber: number | null = null): Row => ({
  id: 1,
  signature: claim.signature,
  repository: claim.repository,
  issueNumber,
  filedAt: new Date(now.getTime() - ageMs),
})

describe('fileOnce', () => {
  it('files a new signature and keeps its number', async () => {
    const { db, rows } = fakeDb()
    expect(await fileOnce(db, claim, async () => issue(7))).toEqual({ filed: issue(7) })
    expect(rows[0]).toMatchObject({ issueNumber: 7, filedAt: now })
  })

  it('reclaims an expired unfinished claim', async () => {
    const { db, rows } = fakeDb([unfinished(UNFINISHED_CLAIM_MS + 1)])
    const open = vi.fn(async () => issue(9))
    expect(await fileOnce(db, claim, open)).toEqual({ filed: issue(9) })
    expect(open).toHaveBeenCalledWith(undefined)
    expect(rows).toEqual([expect.objectContaining({ id: 1, issueNumber: 9, filedAt: now })])
  })

  it('leaves a recent unfinished claim alone', async () => {
    const { db, rows } = fakeDb([unfinished(UNFINISHED_CLAIM_MS - 1)])
    const open = vi.fn(async () => issue(9))
    expect(await fileOnce(db, claim, open)).toEqual({ already: null })
    expect(open).not.toHaveBeenCalled()
    expect(rows[0].issueNumber).toBeNull()
  })

  it('only one pass reclaims an expired claim', async () => {
    const { db, rows } = fakeDb([unfinished(UNFINISHED_CLAIM_MS * 2)])
    const open = vi.fn(async () => issue(9))
    const results = await Promise.all([fileOnce(db, claim, open), fileOnce(db, claim, open)])
    expect(open).toHaveBeenCalledTimes(1)
    expect(results).toContainEqual({ filed: issue(9) })
    expect(results).toContainEqual({ already: null })
    expect(rows[0].issueNumber).toBe(9)
  })

  it('gives a reclaimed claim back when the issue cannot be opened', async () => {
    const { db, rows } = fakeDb([unfinished(UNFINISHED_CLAIM_MS * 2)])
    const open = async () => {
      throw new Error('github down')
    }
    await expect(fileOnce(db, claim, open)).rejects.toThrow('github down')
    expect(rows).toEqual([])
  })

  it('answers the number of a filed signature whose issue is open', async () => {
    const { db } = fakeDb([unfinished(UNFINISHED_CLAIM_MS * 2, 4)])
    const open = vi.fn(async () => issue(9))
    expect(await fileOnce(db, claim, open, async () => false)).toEqual({ already: 4 })
    expect(await fileOnce(db, claim, open)).toEqual({ already: 4 })
    expect(open).not.toHaveBeenCalled()
  })

  it('files again when the issue of the signature was closed', async () => {
    const { db, rows } = fakeDb([unfinished(1000, 4)])
    const open = vi.fn(async () => issue(9))
    expect(await fileOnce(db, claim, open, async () => true)).toEqual({ filed: issue(9) })
    expect(open).toHaveBeenCalledWith(4)
    expect(rows[0]).toMatchObject({ issueNumber: 9, filedAt: now })
  })

  it('keeps the closed issue when its refiling fails', async () => {
    const { db, rows } = fakeDb([unfinished(1000, 4)])
    const open = async () => {
      throw new Error('github down')
    }
    await expect(fileOnce(db, claim, open, async () => true)).rejects.toThrow('github down')
    expect(rows[0].issueNumber).toBe(4)
  })
})
