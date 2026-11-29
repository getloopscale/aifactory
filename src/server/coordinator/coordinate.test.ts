import { afterEach, describe, expect, it, vi } from 'vitest'

import { coordinate, recordedNow, type CoordinatorDeps } from './coordinate'
import type { TaskException } from './exceptions'

const calls = vi.hoisted(() => [] as string[])
vi.mock('./queue-hold', () => ({
  maintainHolds: vi.fn(async () => {
    calls.push('maintainHolds')
    return []
  }),
}))
vi.mock('./exception-facts', () => ({
  readExceptionFacts: vi.fn(async () => {
    calls.push('readExceptionFacts')
    throw new Error('connection reset')
  }),
  readRecordedActions: vi.fn(),
}))
vi.mock('../db', () => ({ getDb: () => ({}) }))
vi.mock('../panel/deps', () => ({
  actionDeps: () => {
    throw new Error('no GitHub App configured')
  },
}))
afterEach(() => {
  calls.length = 0
  vi.unstubAllEnvs()
})

const exception = { taskId: 1, kind: 'failure', head: 'abc@9', evidence: 'e' } as TaskException
const at = new Date('2026-11-29T00:00:00Z')

describe('recordedNow', () => {
  it('keeps that the unblocker proposed the action, so the same pass counts it', () => {
    expect(
      recordedNow(exception, { action: 'send_back', reason: 'r', by: 'unblocker' }, 'applied', at),
    ).toEqual({
      exceptionKind: 'failure',
      headSha: 'abc@9',
      action: 'send_back',
      outcome: 'applied',
      at,
      by: 'unblocker',
    })
  })

  it('records no origin for a decision of the coordinator', () => {
    expect(
      recordedNow(exception, { action: 'escalate', reason: 'r' }, 'applied', at),
    ).not.toHaveProperty('by')
  })
})

describe('the holds of a pass', () => {
  it('are kept before the exceptions are read, so a failed read does not keep them', async () => {
    await expect(coordinate({ db: {} } as CoordinatorDeps, 'auto')).rejects.toThrow(
      'connection reset',
    )
    expect(calls).toEqual(['maintainHolds', 'readExceptionFacts'])
  })

  it('are kept with the coordinator off, and nothing else is read', async () => {
    await coordinate({ db: {} } as CoordinatorDeps, 'off')
    expect(calls).toEqual(['maintainHolds'])
  })

  it.each(['off', 'auto'])(
    'are kept by the cron with the mode %s, even without a configuration',
    async (mode) => {
      vi.stubEnv('FACTORY_COORDINATOR_MODE', mode)
      vi.stubEnv('FACTORY_REVIEW_PATTERN_MODE', 'off')
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const cron = (await import('../crons/coordinate')).default
      await (cron as unknown as { handler: () => Promise<unknown> }).handler()
      expect(calls).toEqual(['maintainHolds'])
    },
  )
})
