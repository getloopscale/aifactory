import { describe, expect, it } from 'vitest'
import { checkAddress, inboxUrl, isLocalHost, parseAddress, savedOrigin } from './address'

const answer =
  (body: unknown, status = 200) =>
  async () => ({
    ok: status < 400,
    status,
    json: async () => body,
  })

describe('parseAddress', () => {
  it('keeps the origin and drops the path', () => {
    expect(parseAddress('http://localhost:3000/inbox?x=1')).toEqual({
      ok: true,
      origin: 'http://localhost:3000',
    })
  })
  it('adds https to a bare host', () => {
    expect(parseAddress(' panel.example.com ')).toEqual({
      ok: true,
      origin: 'https://panel.example.com',
    })
  })
  it('refuses empty, other schemes and nonsense', () => {
    expect(parseAddress('').ok).toBe(false)
    expect(parseAddress('file:///etc/passwd').ok).toBe(false)
    expect(parseAddress('http://').ok).toBe(false)
  })
})

describe('http is only for this machine or a private network', () => {
  it('accepts http for localhost and loopback, private and link-local addresses', () => {
    for (const host of [
      'localhost:3000',
      'factory.localhost',
      '127.0.0.1',
      '127.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.10:8080',
      '169.254.1.1',
      '100.64.0.1',
      '100.127.255.255',
      '[::1]:3000',
      '[fd12:3456::1]',
      '[fc00::1]',
      '[fe80::1]',
      '[::ffff:192.168.1.1]',
    ]) {
      expect(parseAddress(`http://${host}`), host).toMatchObject({ ok: true })
    }
  })
  it('refuses http for a public name or address, with what to do', () => {
    for (const host of [
      'panel.example.com',
      'a.test',
      '8.8.8.8',
      '172.15.0.1',
      '172.32.0.1',
      '192.169.0.1',
      '100.63.0.1',
      '100.128.0.1',
      '11.0.0.1',
      '[2001:db8::1]',
      '[fc::1]',
      '[fe8::1]',
      '[::ffff:8.8.8.8]',
      'localhost.example.com',
      '10.0.0.5.nip.io',
    ]) {
      const r = parseAddress(`http://${host}`)
      expect(r, host).toMatchObject({ ok: false })
      expect(!r.ok && r.reason, host).toContain('https://')
    }
  })
  it('keeps https for any host', () => {
    expect(parseAddress('https://panel.example.com')).toEqual({
      ok: true,
      origin: 'https://panel.example.com',
    })
    expect(parseAddress('https://8.8.8.8').ok).toBe(true)
  })
  it('reads only literal hosts, never a lookalike', () => {
    expect(isLocalHost('LOCALHOST')).toBe(true)
    expect(isLocalHost('10.0.0.256')).toBe(false)
    expect(isLocalHost('10.0.0')).toBe(false)
  })
})

describe('checkAddress', () => {
  it('refuses a public http address before asking it anything', async () => {
    let asked = false
    const r = await checkAddress('http://panel.example.com', async () => {
      asked = true
      return { ok: true, status: 200, json: async () => ({ status: 'ok', framework: 'LoopZero' }) }
    })
    expect(r).toMatchObject({ ok: false })
    expect(asked).toBe(false)
  })
  it('accepts the factory shape', async () => {
    const r = await checkAddress(
      'localhost:3000',
      answer({ status: 'ok', framework: 'LoopZero', timestamp: 1 }),
    )
    expect(r).toEqual({ ok: true, origin: 'https://localhost:3000' })
  })
  it('refuses another shape with the reason', async () => {
    const r = await checkAddress('http://192.168.1.20:3000', answer({ hello: 'world' }))
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.reason).toContain('not the factory')
  })
  it('refuses an error status, a non-JSON body and a network failure', async () => {
    const down = async () => {
      throw new Error('ECONNREFUSED')
    }
    expect(await checkAddress('http://192.168.1.20:3000', answer({}, 502))).toMatchObject({
      ok: false,
    })
    const notJson = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('bad')
      },
    })
    expect(await checkAddress('http://192.168.1.20:3000', notJson)).toMatchObject({ ok: false })
    const r = await checkAddress('http://192.168.1.20:3000', down)
    expect(!r.ok && r.reason).toContain('did not answer')
  })
})

describe('savedOrigin', () => {
  it('keeps a saved origin the address check still accepts', () => {
    expect(savedOrigin({ origin: 'https://panel.example.com' })).toBe('https://panel.example.com')
    expect(savedOrigin({ origin: 'http://192.168.1.20:3000' })).toBe('http://192.168.1.20:3000')
  })
  it('drops a public http origin saved before the rule, so the address is asked again', () => {
    expect(savedOrigin({ origin: 'http://panel.example.com' })).toBeNull()
    expect(savedOrigin({ origin: 'http://8.8.8.8:3000' })).toBeNull()
  })
  it('drops anything that is not an origin', () => {
    expect(savedOrigin({ origin: 'file:///etc/passwd' })).toBeNull()
    expect(savedOrigin({ origin: 'https://panel.example.com/inbox' })).toBeNull()
    expect(savedOrigin({ origin: 'panel.example.com' })).toBeNull()
    expect(savedOrigin({ origin: '' })).toBeNull()
    expect(savedOrigin({ origin: 3 })).toBeNull()
    expect(savedOrigin({})).toBeNull()
    expect(savedOrigin(null)).toBeNull()
    expect(savedOrigin('https://panel.example.com')).toBeNull()
  })
})

describe('inboxUrl', () => {
  it('is the inbox of an accepted origin', () => {
    expect(inboxUrl('https://panel.example.com')).toBe('https://panel.example.com/api/panel/inbox')
    expect(inboxUrl('http://localhost:3000')).toBe('http://localhost:3000/api/panel/inbox')
  })
  it('is nothing for an origin the address check refuses, so no cookie is sent there', () => {
    expect(inboxUrl('http://panel.example.com')).toBeNull()
    expect(inboxUrl('https://panel.example.com/x')).toBeNull()
    expect(inboxUrl(null)).toBeNull()
  })
})
