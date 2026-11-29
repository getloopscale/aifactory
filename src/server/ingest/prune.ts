import { and, eq, lt, notExists, sql } from 'drizzle-orm'

import type { Database } from '../db'
import { ingress, task } from '../db/schema'
import { CATCH_UP_WINDOW_MS } from '../factory/catch-up'

/**
 * The time before which an ignored delivery is no longer kept. Past the catch-up window GitHub no longer
 * lists the delivery, so nothing asks for it again and its row no longer stops a second recording of it.
 */
export function ignoredCutoff(now: Date): Date {
  return new Date(now.getTime() - CATCH_UP_WINDOW_MS)
}

/** The ignored deliveries older than `cutoff` that no task names. */
export const prunable = (cutoff: Date) =>
  and(
    eq(ingress.outcome, 'ignored'),
    lt(ingress.receivedAt, cutoff),
    notExists(sql`(select 1 from ${task} where ${task.ingressId} = ${ingress.id})`),
  )

/**
 * Deletes the deliveries that became nothing, once the catch-up window has passed (#823). A delivery that
 * was taken or routed is history and stays. Returns how many rows went.
 */
export async function pruneIgnored(db: Database, now = new Date()): Promise<number> {
  const gone = await db
    .delete(ingress)
    .where(prunable(ignoredCutoff(now)))
    .returning({ id: ingress.id })
  return gone.length
}
