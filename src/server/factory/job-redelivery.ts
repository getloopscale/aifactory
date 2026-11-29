import { eq } from 'drizzle-orm'

import type { Database } from '../db'
import { task, type TaskStage } from '../db/schema'

import { mergeDetailOf } from './merge-task'
import { enterStage } from './stages'
import { outcome, type Facts } from './transitions'

/**
 * Why a job of one attempt that was delivered again ends without doing its work. LoopZero's `dequeue` takes a
 * job whose lease lapsed again whatever its `max_attempts` (only `nack` compares them; to be filed on
 * getloopscale/loopzero), so a job that declares `maxAttempts: 1` reads `attempt` itself.
 */
export const WORKER_STOPPED = 'the worker that ran this job stopped'

/**
 * A job is delivered more than once only when the lease of the worker that took it lapsed: every job the
 * factory queues again (a pause, a terminal, a busy session) is a new job, with an attempt of its own.
 */
export const redelivered = (attempt: number): boolean => attempt > 1

export type StoppedJob = {
  /** The job's name, kept on the failure. */
  job: string
  attempt: number
  /** `run_stopped` for a run (`run-task`, `resume-task`), `merge_stopped` for `merge-task`. */
  event: 'run_stopped' | 'merge_stopped'
  /** The commit a `merge-task` was queued to merge: a merge of another commit is not this job's. */
  sha?: string
}

export type Stopped = { status: 'failed'; stage: TaskStage } | { status: 'skipped'; reason: string }

/**
 * Whether the task is still where the stopped job left it. `transitions.ts` says which stages are the job's,
 * and a merge job owns only the merge of its own commit (`waiting`, the sha of the task's last `merge` stage).
 */
export function decideStopped(row: Facts, job: StoppedJob, waiting?: string): Stopped {
  const allowed = outcome(row, job.event)
  if (allowed.kind !== 'action') return { status: 'skipped', reason: allowed.reason }
  if (job.sha && waiting !== job.sha) {
    return {
      status: 'skipped',
      reason: `the merge the task waits for is of ${waiting ?? 'no commit'}, not ${job.sha}`,
    }
  }
  return { status: 'failed', stage: row.stage }
}

/**
 * Records the `failed` stage of a task whose job was delivered again, with `WORKER_STOPPED` as its reason, so a
 * person sees it instead of a second run or a merge acknowledged with nothing done. The task's row is locked
 * while it is decided, and a task that moved on (cancelled, finished, sent back to another merge) is left alone.
 * The reason matches no automatic retry: a merge may already have changed GitHub, and a person looks first.
 */
export async function failStoppedTask(
  db: Database,
  taskId: number,
  job: StoppedJob,
): Promise<Stopped> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(task).where(eq(task.id, taskId)).for('update')
    if (!row) return { status: 'skipped', reason: `task ${taskId} does not exist` }
    const waiting = job.sha ? (await mergeDetailOf(tx as never, taskId))?.sha : undefined
    const decided = decideStopped(row, job, waiting)
    if (decided.status === 'failed') {
      await enterStage(tx as never, taskId, 'failed', {
        failedAt: row.stage,
        error: WORKER_STOPPED,
        job: job.job,
        attempt: job.attempt,
      })
    }
    return decided
  })
}

/** The line a handler logs for a job it did not run again. */
export function logStopped(
  job: string,
  attempt: number,
  ids: Record<string, unknown>,
  ended: unknown,
) {
  console.log(JSON.stringify({ event: 'job_redelivered', job, attempt, ...ids, ended }))
}
