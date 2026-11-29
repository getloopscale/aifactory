import { describe, expect, it } from 'vitest'

import { recordedNow } from './coordinate'
import type { TaskException } from './exceptions'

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
