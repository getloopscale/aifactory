import { beforeEach, describe, expect, it, vi } from 'vitest'

const recorded = vi.hoisted(() => ({ calls: [] as unknown[][], stage: 'released' }))

vi.mock('../db', () => ({ getDb: () => ({}) }))
vi.mock('./settings', () => ({ effectiveEnv: async () => ({}) }))
vi.mock('./deps', () => ({
  factoryDeps: () => {
    throw new Error('FACTORY_AGENT is not set')
  },
}))
vi.mock('./stages', () => ({
  // The task is in `recorded.stage`; the write takes only from the stages it is given.
  enterStageFrom: async (...args: unknown[]) => {
    recorded.calls.push(args)
    return (args[2] as string[]).includes(recorded.stage)
  },
}))

import { FAILS_FROM, jobDeps } from './job-deps'

describe('jobDeps', () => {
  beforeEach(() => {
    recorded.calls.length = 0
  })

  it('fails a task in intake, waiting or merge when the configuration does not load', async () => {
    recorded.stage = 'intake'
    await expect(jobDeps(4)).rejects.toThrow('FACTORY_AGENT is not set')
    expect(recorded.calls).toEqual([
      [{}, 4, FAILS_FROM, 'failed', { failedAt: 'config', error: 'FACTORY_AGENT is not set' }],
    ])
  })

  it("leaves a released task released when the conversation job's configuration fails", async () => {
    recorded.stage = 'released'
    await expect(jobDeps(4)).rejects.toThrow('FACTORY_AGENT is not set')
    expect(FAILS_FROM).toEqual(['intake', 'waiting', 'merge'])
    for (const stage of ['done', 'released', 'cancelled', 'handoff']) {
      expect(FAILS_FROM).not.toContain(stage)
    }
  })
})
