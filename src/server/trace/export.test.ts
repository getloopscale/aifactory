import { describe, expect, it, vi } from 'vitest'

import { exportTrace, privateHost, traceEndpoint } from './export'

const ENDPOINT = 'https://looptrace.example/v1/traces'

describe('traceEndpoint', () => {
  it.each([undefined, '', '   '])('is off for %j', (value) => {
    expect(traceEndpoint({ FACTORY_TRACE_ENDPOINT: value })).toBeUndefined()
  })

  it.each([
    ENDPOINT,
    'http://127.0.0.1:4318/v1/traces',
    'http://localhost:4318/v1/traces',
    'http://LOCALHOST/v1/traces',
    'http://10.1.2.3/v1/traces',
    'http://172.16.0.1/v1/traces',
    'http://172.31.255.255/v1/traces',
    'http://192.168.1.10/v1/traces',
    'http://[::1]:4318/v1/traces',
    'http://[fd12::1]/v1/traces',
    'http://[fc00::1]/v1/traces',
  ])('accepts %s', (value) => {
    expect(traceEndpoint({ FACTORY_TRACE_ENDPOINT: ` ${value} ` })).toBe(value)
  })

  it.each([
    'http://example.com/v1/traces',
    'http://x/v1/traces',
    'http://8.8.8.8/v1/traces',
    'http://172.15.0.1/v1/traces',
    'http://172.32.0.1/v1/traces',
    'http://192.169.0.1/v1/traces',
    'http://11.0.0.1/v1/traces',
    'http://[2001:db8::1]/v1/traces',
    'http://[fe80::1]/v1/traces',
    'http://localhost.example.com/v1/traces',
    'ftp://127.0.0.1/v1/traces',
    'file:///v1/traces',
  ])('refuses %s', (value) => {
    expect(() => traceEndpoint({ FACTORY_TRACE_ENDPOINT: value })).toThrow(
      /^FACTORY_TRACE_ENDPOINT must be https, or http only to a loopback or private address: /,
    )
  })

  it('names the scheme and host it refused, never the credentials', () => {
    expect(() =>
      traceEndpoint({ FACTORY_TRACE_ENDPOINT: 'http://user:secret@example.com:80/v1' }),
    ).toThrow(/: http:\/\/example\.com$/)
  })

  it.each(['looptrace.example/v1/traces', 'https://', 'not a url'])(
    'refuses %j as not a URL',
    (value) => {
      expect(() => traceEndpoint({ FACTORY_TRACE_ENDPOINT: value })).toThrow(
        'FACTORY_TRACE_ENDPOINT is not a URL',
      )
    },
  )
})

describe('privateHost', () => {
  it('reads brackets off an IPv6 host', () => {
    expect(privateHost('[::1]')).toBe(true)
    expect(privateHost('::1')).toBe(true)
    expect(privateHost('[::2]')).toBe(false)
  })
})

describe('exportTrace', () => {
  it('sends nothing without an endpoint', async () => {
    const send = vi.fn()
    expect(await exportTrace({}, {}, send as never)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses a clear-text public endpoint before sending anything', async () => {
    const send = vi.fn()
    const env = { FACTORY_TRACE_ENDPOINT: 'http://example.com/v1/traces', FACTORY_TRACE_TOKEN: 't' }
    await expect(exportTrace({}, env, send as never)).rejects.toThrow('FACTORY_TRACE_ENDPOINT')
    expect(send).not.toHaveBeenCalled()
  })

  it('posts the JSON with the bearer token', async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    const env = { FACTORY_TRACE_ENDPOINT: ENDPOINT, FACTORY_TRACE_TOKEN: 't' }
    expect(await exportTrace({ a: 1 }, env, send as never)).toBe(true)
    const [url, init] = send.mock.calls[0]!
    expect(url).toBe(ENDPOINT)
    expect(init.headers.authorization).toBe('Bearer t')
    expect(init.body).toBe('{"a":1}')
  })

  it('throws on a refusal so the queue retries', async () => {
    const send = vi.fn().mockResolvedValue({ ok: false, status: 500 })
    await expect(
      exportTrace({}, { FACTORY_TRACE_ENDPOINT: ENDPOINT }, send as never),
    ).rejects.toThrow('500')
  })
})
