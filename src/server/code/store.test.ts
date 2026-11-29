import { describe, expect, it } from 'vitest'

import { CLAIM_STALE_MS, claimStep } from './store'
import { transition } from './transitions'

const stale = CLAIM_STALE_MS + 1000

describe('claimStep', () => {
  it('waits for a claim touched within the stale time', () => {
    expect(claimStep('running', CLAIM_STALE_MS - 1, true)).toEqual({ kind: 'busy' })
    expect(claimStep('starting', 0, false)).toEqual({ kind: 'busy' })
  })

  it('takes a stale claim again when a message waits', () => {
    expect(claimStep('running', stale, true)).toEqual({ kind: 'claim', state: 'starting' })
    expect(claimStep('starting', stale, true)).toEqual({ kind: 'claim', state: 'starting' })
  })

  it('fails a stale claim whose message was already marked, so the session takes a message again', () => {
    for (const state of ['running', 'starting'] as const) {
      const step = claimStep(state, stale, false)
      expect(step).toEqual({ kind: 'lost', state: 'failed' })
      expect(transition('failed', 'message').action).toBe('move')
    }
  })

  it('claims a queued session with a message, and nothing without one', () => {
    expect(claimStep('queued', 0, true)).toEqual({ kind: 'claim', state: 'starting' })
    expect(claimStep('queued', stale, false)).toEqual({ kind: 'nothing' })
    expect(claimStep('idle', stale, true)).toEqual({ kind: 'nothing' })
    expect(claimStep('failed', stale, false)).toEqual({ kind: 'nothing' })
  })
})
