import { afterEach, describe, expect, it, vi } from 'vitest'

const pool = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('../db', () => ({ getPool: () => pool }))

import { GET } from './ready'

type Handler = (ctx: unknown) => Promise<Response>
const ready = () => (GET as unknown as { handler: Handler }).handler({})

afterEach(() => vi.restoreAllMocks())

describe('GET /api/ready', () => {
  it('answers 503 with no detail of the database when it is down', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    pool.query.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5:5432 user "factory"'))

    const response = await ready()

    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body).toEqual({ status: 'not_ready' })
    expect(body).not.toHaveProperty('error')
    expect(JSON.stringify(body)).not.toContain('10.0.0.5')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED 10.0.0.5:5432'))
  })

  it('answers 200 with the latency when the database answers', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] })

    const response = await ready()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ready',
      database: { status: 'up', latencyMs: expect.any(Number) },
    })
  })
})
