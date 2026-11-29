import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, get, post } from './api'

afterEach(() => vi.unstubAllGlobals())

const answer = (body: string, status = 200) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  )

describe('request', () => {
  it('rejects an HTML error response with its HTTP status', async () => {
    answer('<html><body>Bad Gateway</body></html>', 502)
    const error = await get('/api/panel/x').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 502, message: '502', code: undefined })
  })

  it('rejects a text 401 with an ApiError, not a SyntaxError', async () => {
    answer('Unauthorized', 401)
    await expect(post('/api/panel/x')).rejects.toMatchObject({ name: 'ApiError', status: 401 })
  })

  it('preserves JSON error details and successful response parsing', async () => {
    answer(JSON.stringify({ error: 'workspace_unavailable', message: 'No workspace' }), 409)
    await expect(get('/x')).rejects.toMatchObject({
      status: 409,
      message: 'No workspace',
      code: 'workspace_unavailable',
    })
    answer(JSON.stringify({ error: { message: 'nested' } }), 400)
    await expect(get('/x')).rejects.toMatchObject({ message: 'nested', code: undefined })
    answer('', 500)
    await expect(get('/x')).rejects.toMatchObject({ message: '500', status: 500 })
    answer(JSON.stringify({ n: 1 }))
    await expect(get('/x')).resolves.toEqual({ n: 1 })
    answer('')
    await expect(get('/x')).resolves.toBeUndefined()
  })

  it('still fails on a successful response that is not JSON', async () => {
    answer('<html></html>')
    await expect(get('/x')).rejects.toBeInstanceOf(SyntaxError)
  })
})
