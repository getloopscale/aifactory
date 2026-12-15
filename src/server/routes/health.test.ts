import { describe, expect, it, vi } from 'vitest'

const SHA = 'c0ffee'.padEnd(40, '1')
const identity = vi.hoisted(() => ({ commit: null as string | null }))
vi.mock('../factory/build-identity', () => ({ buildCommit: () => identity.commit }))

import { GET } from './health'

const health = () =>
  (GET as unknown as { handler: (ctx: unknown) => Record<string, unknown> }).handler({})

describe('GET /api/health', () => {
  it('names the commit the running build was made from', () => {
    identity.commit = SHA
    expect(health()).toMatchObject({ status: 'ok', framework: 'LoopZero', commit: SHA })
  })

  it('says null when the build does not know its commit', () => {
    identity.commit = null
    expect(health()).toMatchObject({ status: 'ok', commit: null })
  })
})
