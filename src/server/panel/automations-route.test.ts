import { evaluateRoutePolicy, type RoutePolicy } from 'loopzero/server/define'
import { afterEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ getDb: vi.fn(() => ({ fake: 'db' })) }))
vi.mock('../db', () => db)
const facts = vi.hoisted(() => ({
  readAutomationFacts: vi.fn(async () => ({ releaseOverrides: 0, latest: {} })),
}))
vi.mock('./automations', async (original) => ({
  ...(await original<typeof import('./automations')>()),
  ...facts,
}))

import { GET } from '../routes/panel/automations'

type Handler = (ctx: unknown) => Promise<unknown>
const run = () => (GET as unknown as { handler: Handler }).handler({ params: {}, query: {} })

afterEach(() => vi.unstubAllEnvs())

describe('GET /api/panel/automations', () => {
  it('lets only the owner in', async () => {
    const policy = GET.policy as RoutePolicy<unknown, unknown, unknown>
    const input = (subject: { id: string } | null) => ({ subject, query: {}, body: {}, params: {} })
    expect(await evaluateRoutePolicy(policy, input(null))).toMatchObject({ allowed: false })
    expect(await evaluateRoutePolicy(policy, input({ id: 'owner' }))).toEqual({ allowed: true })
  })

  it('answers every automation with the modes of the environment and what the database holds', async () => {
    vi.stubEnv('FACTORY_IMPROVER_MODE', 'auto')
    const view = (await run()) as {
      automations: { id: string; modes: { value: string }[]; lastDecision?: unknown }[]
    }
    expect(facts.readAutomationFacts).toHaveBeenCalledWith({ fake: 'db' })
    const improve = view.automations.find((a) => a.id === 'improve')
    expect(improve?.modes[0]?.value).toBe('auto')
    expect(improve?.lastDecision).toBeNull()
  })
})
