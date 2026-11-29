import { JobLeaseLostError } from '@getloopscale/loopzero/server/jobs'

/** How long the worker leases a job for, and how often a live run renews that lease. */
export const LOCK_SECONDS = 120
export const HEARTBEAT_MS = 40_000

/**
 * Runs `work` and renews the job's lease every `everyMs` while it runs. A run lasts up to half an
 * hour and the lease two minutes, so without this another worker would take the job. Only a lost lease
 * (`JobLeaseLostError`: another worker holds the job, and the job's `signal` aborts the run) stops the
 * renewals; any other failure (a dropped connection, a pool timeout) is logged and the next tick tries again,
 * since the lease still holds until it expires. The error is not thrown here, because `work` decides what to
 * do about it.
 */
export async function withLeaseHeartbeat<T>(
  extendLease: (seconds: number) => Promise<void>,
  work: () => Promise<T>,
  { everyMs = HEARTBEAT_MS, seconds = LOCK_SECONDS } = {},
): Promise<T> {
  const timer = setInterval(() => {
    extendLease(seconds).catch((error: unknown) => {
      if (error instanceof JobLeaseLostError) {
        clearInterval(timer)
        return
      }
      console.warn(
        JSON.stringify({
          event: 'lease_renewal_failed',
          error: error instanceof Error ? error.message : String(error),
        }),
      )
    })
  }, everyMs)
  try {
    return await work()
  } finally {
    clearInterval(timer)
  }
}
