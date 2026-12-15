import { evaluateRoutePolicy, type RoutePolicy } from 'loopzero/server/define'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const deps = vi.hoisted(() => ({ workDeps: vi.fn(() => ({ fake: 'deps' })) }))
vi.mock('./deps', () => deps)
const work = vi.hoisted(() => ({ listRepositories: vi.fn() }))
vi.mock('./work', () => work)

import { GET } from '../routes/panel/repositories'

type Handler = (ctx: unknown) => Promise<unknown>
const run = () => (GET as unknown as { handler: Handler }).handler({ params: {}, query: {} })

const APP = { GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY_PATH: '/keys/app.pem' }

beforeEach(() => {
  vi.clearAllMocks()
  for (const [name, value] of Object.entries(APP)) vi.stubEnv(name, value)
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /api/panel/repositories', () => {
  it('lets only the owner in', async () => {
    const policy = GET.policy as RoutePolicy<unknown, unknown, unknown>
    const input = (subject: { id: string } | null) => ({ subject, query: {}, body: {}, params: {} })
    expect(await evaluateRoutePolicy(policy, input(null))).toMatchObject({ allowed: false })
    expect(await evaluateRoutePolicy(policy, input({ id: 'owner' }))).toEqual({ allowed: true })
  })

  for (const missing of Object.keys(APP)) {
    it(`answers an empty view naming the App as not configured when ${missing} is not set`, async () => {
      vi.stubEnv(missing, '')
      expect(await run()).toEqual({
        repositories: [],
        agents: [],
        installUrl: null,
        installations: [],
        owner: null,
        error: null,
        notConfigured: 'github_app',
      })
      expect(deps.workDeps).not.toHaveBeenCalled()
      expect(work.listRepositories).not.toHaveBeenCalled()
    })
  }

  it('lists the repositories through the App when it is configured', async () => {
    const listed = { repositories: [], error: 'GitHub said no' }
    work.listRepositories.mockResolvedValue(listed)
    expect(await run()).toBe(listed)
    expect(work.listRepositories).toHaveBeenCalledWith({ fake: 'deps' })
  })
})
