import { afterEach, describe, expect, it, vi } from 'vitest'

import { POST } from './login'

type Handler = (ctx: unknown) => Promise<Response>
const call = (token: string, forwardedFor: string) =>
  (POST as unknown as { handler: Handler }).handler({
    body: { token },
    request: new Request('http://localhost:3000/api/panel/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': forwardedFor },
    }),
  })

const TOKEN = 't'.repeat(40)

afterEach(() => vi.unstubAllEnvs())

describe('POST /api/panel/login', () => {
  it('does not let a changing X-Forwarded-For skip the limit, and the right token still signs in', async () => {
    vi.stubEnv('FACTORY_PANEL_TOKEN', TOKEN)
    vi.stubEnv('FACTORY_PANEL_SECRET', 's'.repeat(40))
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) statuses.push((await call('wrong', `10.0.0.${i}`)).status)
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
    const right = await call(TOKEN, '10.0.0.99')
    expect(right.status).toBe(200)
    expect(right.headers.get('set-cookie')).toMatch(/^aifactory_panel=/)
  })
})
