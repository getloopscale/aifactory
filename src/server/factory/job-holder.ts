import { and, eq, sql } from 'drizzle-orm'

import type { Database } from '../db'
import { task } from '../db/schema'

/**
 * Which delivery holds a piece of work (#948). A job delivered again knows only the task or the session it was
 * queued for, so the work records the job that took it: a redelivery fails only what is still its own, never the
 * run, turn or message a newer job holds.
 */
export type Holder = {
  /** The job that took the work, or null when no delivery recorded itself. */
  jobId: string | null
  /** That delivery ended on its own, so what it left is not its to fail. Work that ends with its state leaves it out. */
  ended?: boolean
}

/**
 * The id of the job this handler is a delivery of. LoopZero gives a handler its `attempt` but not its job
 * (to be filed on getloopscale/loopzero), so it is read from the queue: the one row of that name under a lease,
 * on that attempt, whose input holds the handler's. Null when no row or more than one matches, since a guess
 * would name another job's work.
 */
export async function deliveredJob(
  db: Database,
  name: string,
  input: Record<string, unknown>,
  attempt: number,
): Promise<string | null> {
  const found = await db.execute<{ id: string }>(
    sql`select id from loopzero_jobs
        where name = ${name} and attempts = ${attempt} and failed_at is null and locked_until > now()
          and input @> ${JSON.stringify(input)}::jsonb
        limit 2`,
  )
  return found.rows.length === 1 ? found.rows[0]!.id : null
}

/**
 * Why the work is not the redelivered job's to fail, or undefined when it is. Work with no recorded holder, or a
 * job that could not be told apart, is failed as it always was: nothing says another delivery has it.
 */
export function heldByAnother(
  holder: Holder,
  jobId: string | null | undefined,
): string | undefined {
  if (!jobId || !holder.jobId) return undefined
  if (holder.jobId !== jobId) return `the work is held by job ${holder.jobId}, not ${jobId}`
  return holder.ended
    ? `the delivery of job ${jobId} that held the work ended on its own`
    : undefined
}

/** Records the delivery that takes the task's run. A job that could not be told apart records no holder. */
export async function holdRun(db: Database, taskId: number, jobId: string | null): Promise<void> {
  await db.update(task).set({ runJobId: jobId, runJobEndedAt: null }).where(eq(task.id, taskId))
}

/** Records that the delivery ended on its own, while the run is still the one it recorded. */
export async function endRunHold(
  db: Database,
  taskId: number,
  jobId: string | null,
): Promise<void> {
  if (!jobId) return
  await db
    .update(task)
    .set({ runJobEndedAt: sql`now()` })
    .where(and(eq(task.id, taskId), eq(task.runJobId, jobId)))
}

/** Runs `work` as the delivery that holds the task's run, and records its end however `work` ends. */
export async function whileHoldingRun<T>(
  db: Database,
  taskId: number,
  jobId: string | null,
  work: () => Promise<T>,
): Promise<T> {
  await holdRun(db, taskId, jobId)
  try {
    return await work()
  } finally {
    await endRunHold(db, taskId, jobId)
  }
}
