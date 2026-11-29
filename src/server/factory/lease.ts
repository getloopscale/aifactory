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
 *
 * The lost lease is told by its `name`, not by `instanceof`: the package bundles `JobLeaseLostError` in two
 * chunks, and an error made by the other copy is not an instance of the one imported here.
 */
export async function withLeaseHeartbeat<T>(
  extendLease: (seconds: number) => Promise<void>,
  work: () => Promise<T>,
  { everyMs = HEARTBEAT_MS, seconds = LOCK_SECONDS } = {},
): Promise<T> {
  const timer = setInterval(() => {
    extendLease(seconds).catch((error: unknown) => {
      if (leaseLost(error)) {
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

/** Whether a renewal failed because another worker holds the job, whichever copy of the class made the error. */
export const leaseLost = (error: unknown): boolean =>
  error instanceof Error && error.name === 'JobLeaseLostError'
