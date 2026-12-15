import { evaluateRoutePolicy, type RoutePolicy } from 'loopzero/server/define'
import { describe, expect, it, vi } from 'vitest'

import { ScorerBaseChanged, ScorerFormRefused } from '../../../scoring/scorer-draft'

vi.mock('../../../db', () => ({ getDb: vi.fn() }))

import { GET, POST, scorerRefusal } from './scorers'

const input = (subject: { id: string } | null) => ({ subject, query: {}, body: {}, params: {} })

describe.each([
  ['GET /api/panel/self-improvement/scorers', GET],
  ['POST /api/panel/self-improvement/scorers', POST],
])('%s (#1102)', (_name, handler) => {
  const policy = handler.policy as RoutePolicy<unknown, unknown, unknown>

  it('refuses a caller without the owner session', async () => {
    expect(await evaluateRoutePolicy(policy, input(null))).toEqual({
      allowed: false,
      reason: 'sign in to the panel',
    })
    expect(await evaluateRoutePolicy(policy, input({ id: 'someone' }))).toMatchObject({
      allowed: false,
    })
  })

  it('lets the owner in', async () => {
    expect(await evaluateRoutePolicy(policy, input({ id: 'owner' }))).toEqual({ allowed: true })
  })
})

describe('what a refused scorer answers (#1102)', () => {
  it('names the field and the reason, with 400', async () => {
    const response = scorerRefusal(new ScorerFormRefused({ field: 'roles', reason: 'none' }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'roles.none' })
  })

  it('answers 409 for a base whose files moved and 502 for GitHub refusing', async () => {
    expect(scorerRefusal(new ScorerBaseChanged('RUBRICS moved')).status).toBe(409)
    const github = scorerRefusal(new Error('GitHub answered 403 writing a tree'))
    expect(github.status).toBe(502)
    expect(await github.json()).toMatchObject({ message: expect.stringContaining('403') })
  })

  it('takes only a form of the expected shape', () => {
    const schema = (POST as { body?: unknown }).body as {
      safeParse: (v: unknown) => { success: boolean }
    }
    expect(schema.safeParse({ name: 'x' }).success).toBe(false)
    expect(
      schema.safeParse({
        name: 'x',
        question: 'q',
        roles: ['planner'],
        needsIssue: false,
        assess: 'a',
        outOfScope: 'o',
        labels: [],
      }).success,
    ).toBe(false)
  })
})
