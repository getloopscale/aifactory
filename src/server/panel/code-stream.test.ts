import { describe, expect, it } from 'vitest'

import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

import type { Database } from '../db'

import { codeSince } from './stream'

type Row = { sessionId: string; seq: number }

/**
 * A stand-in for the reads `codeSince` makes: the head of each session that has not ended or that the cursor
 * follows, then, for each session whose head is past its cursor and in the order of the heads, that session's
 * events after the cursor. `ended` names the sessions that ended; `wheres` keeps the head reads' conditions.
 */
function fakeDb(committed: Row[], cursor: Map<string, number>, ended = new Set<string>()) {
  let queue: string[] = []
  const wheres: SQL[] = []
  let reading: 'heads' | 'events' = 'events'
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => {
      reading = 'heads'
      return chain
    },
    where: (condition: SQL) => {
      if (reading === 'heads') wheres.push(condition)
      return chain
    },
    orderBy: () => chain,
    groupBy: async () => {
      reading = 'events'
      const heads = new Map<string, number>()
      for (const r of committed) {
        if (ended.has(r.sessionId) && !cursor.has(r.sessionId)) continue
        heads.set(r.sessionId, Math.max(heads.get(r.sessionId) ?? 0, r.seq))
      }
      queue = [...heads].filter(([id, head]) => head > (cursor.get(id) ?? 0)).map(([id]) => id)
      return [...heads].map(([sessionId, seq]) => ({
        sessionId,
        seq,
        state: ended.has(sessionId) ? 'ended' : 'running',
      }))
    },
    limit: async (n: number) => {
      const id = queue.shift()
      return committed
        .filter((r) => r.sessionId === id && r.seq > (cursor.get(id!) ?? 0))
        .slice(0, n)
        .map((r) => ({ ...r, kind: 'agent_message', tool: null, content: '', at: new Date(0) }))
    },
  }
  return { db: { select: () => chain } as unknown as Database, wheres }
}

const sent = (events: Awaited<ReturnType<typeof codeSince>>) =>
  events.flatMap((e) => (e.type === 'code' ? [`${e.sessionId}${e.event.seq}`] : []))

describe('codeSince', () => {
  it('keeps a cursor per session and moves it past what it sent', async () => {
    const cursor = new Map<string, number>()
    const { db } = fakeDb([{ sessionId: 'a', seq: 1 }], cursor)
    expect(sent(await codeSince(db, cursor))).toEqual(['a1'])
    expect(cursor.get('a')).toBe(1)
    expect(await codeSince(db, cursor)).toEqual([])
  })

  it('sends events of interleaved sessions, none twice and none missed', async () => {
    const committed: Row[] = [
      { sessionId: 'a', seq: 1 },
      { sessionId: 'b', seq: 1 },
    ]
    const cursor = new Map([['a', 1]])
    const { db } = fakeDb(committed, cursor)
    expect(sent(await codeSince(db, cursor))).toEqual(['b1'])
    committed.push(
      { sessionId: 'a', seq: 2 },
      { sessionId: 'b', seq: 2 },
      { sessionId: 'a', seq: 3 },
    )
    expect(sent(await codeSince(db, cursor))).toEqual(['a2', 'a3', 'b2'])
    expect(await codeSince(db, cursor)).toEqual([])
  })

  it('sends nothing for an append that rolled back: it left no row, so no head moved', async () => {
    const cursor = new Map([['a', 1]])
    const { db } = fakeDb([{ sessionId: 'a', seq: 1 }], cursor)
    expect(await codeSince(db, cursor)).toEqual([])
    expect(cursor.get('a')).toBe(1)
  })

  it('reads the heads only of sessions that have not ended, and of the ones it follows', async () => {
    const cursor = new Map<string, number>()
    const { db, wheres } = fakeDb([{ sessionId: 'old', seq: 3 }], cursor, new Set(['old']))
    expect(await codeSince(db, cursor)).toEqual([])
    cursor.set('a', 0)
    await codeSince(db, cursor)
    const [first, second] = wheres.map((w) => new PgDialect().sqlToQuery(w))
    expect(first.sql).toBe('"code_session"."state" <> $1')
    expect(first.params).toEqual(['ended'])
    expect(second.sql).toBe('("code_session"."state" <> $1 or "code_event"."session_id" in ($2))')
    expect(second.params).toEqual(['ended', 'a'])
  })

  it('sends the event a followed session ended with, then stops following it', async () => {
    const committed: Row[] = [{ sessionId: 'a', seq: 1 }]
    const cursor = new Map<string, number>()
    const ended = new Set<string>()
    const { db } = fakeDb(committed, cursor, ended)
    expect(sent(await codeSince(db, cursor))).toEqual(['a1'])
    committed.push({ sessionId: 'a', seq: 2 })
    ended.add('a')
    expect(sent(await codeSince(db, cursor))).toEqual(['a2'])
    expect(cursor.has('a')).toBe(false)
    expect(await codeSince(db, cursor)).toEqual([])
  })

  it('keeps following an ended session until its backlog is sent, page by page', async () => {
    const committed: Row[] = Array.from({ length: 501 }, (_, i) => ({ sessionId: 'a', seq: i + 1 }))
    const cursor = new Map([['a', 0]])
    const { db } = fakeDb(committed, cursor, new Set(['a']))
    expect((await codeSince(db, cursor)).length).toBe(500)
    expect(cursor.get('a')).toBe(500)
    expect(sent(await codeSince(db, cursor))).toEqual(['a501'])
    expect(cursor.has('a')).toBe(false)
  })
})
