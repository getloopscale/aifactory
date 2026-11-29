import { describe, expect, it } from 'vitest'

import { jobOf, RUN_JOBS } from './supervise'

const failed = { id: '7', failed: true, error: 'boom' }
const live = { id: '7', failed: false, error: null }
const other = { id: '8', failed: false, error: null }

describe('the job that stands for a queued task', () => {
  it('is the live one when a failed row of the same task is kept beside it, in either order', () => {
    expect(jobOf([failed, live], 7)).toBe(live)
    expect(jobOf([live, failed], 7)).toBe(live)
  })

  it('is the failed one when no live row is left, and none when the task has no row', () => {
    expect(jobOf([other, failed], 7)).toBe(failed)
    expect(jobOf([other], 7)).toBeUndefined()
    expect(jobOf([], 7)).toBeUndefined()
  })
})

describe('the jobs whose lock keeps a run alive', () => {
  it('are the ones that run a task, and no other job of it', () => {
    expect([...RUN_JOBS].sort()).toEqual(['merge-task', 'resume-task', 'run-task'])
  })
})
