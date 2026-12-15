import { Provider } from 'loopzero-agents'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ASSIST_PROVIDER_KEY,
  isCreditRefusal,
  parseRefusal,
  refusalKey,
  refusalReason,
  watchedFetch,
  watchedProviders,
  type RefusalStore,
} from './assist-provider'

const KEY = 'sk-ant-api03-SENTINEL-KEY'
const ACCOUNT = 'org-SENTINEL-ACCOUNT acme-billing@example.com'

/** Anthropic's answer to a call from an account with no credit, with account data in it. */
const creditBody = JSON.stringify({
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: `Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits. (${ACCOUNT})`,
  },
})

const malformedBody = JSON.stringify({
  type: 'error',
  error: { type: 'invalid_request_error', message: `messages: field required (${ACCOUNT})` },
})

/** OpenRouter's answer to a key it refuses, as production got it (#1137). */
const authBody = JSON.stringify({ error: { message: 'User not found.', code: 401 } })

/** The store as `settingStore` keeps it: one refusal per provider, cleared only by an answer of that provider. */
function memoryStore() {
  const calls: { kind: 'refused' | 'accepted'; provider: string; at: Date; reason?: string }[] = []
  const refusals = new Map<string, { since: Date; at: Date; reason: string }>()
  const store: RefusalStore = {
    async refused(provider, at, reason) {
      calls.push({ kind: 'refused', provider, at, reason })
      const had = refusals.get(provider)
      refusals.set(provider, { since: had?.since ?? at, at, reason: had?.reason ?? reason })
    },
    async accepted(provider, startedAt) {
      calls.push({ kind: 'accepted', provider, at: startedAt })
      const had = refusals.get(provider)
      if (had && had.at < startedAt) refusals.delete(provider)
    },
  }
  return {
    store,
    calls,
    current: (provider = 'anthropic') => refusals.get(provider) ?? null,
  }
}

const answer = (status: number, body: string) => async () => new Response(body, { status })

let logs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  logs = []
})
const captureLogs = () => {
  const keep = (...args: unknown[]) => void logs.push(args.map(String).join(' '))
  vi.spyOn(console, 'log').mockImplementation(keep)
  vi.spyOn(console, 'error').mockImplementation(keep)
}

describe('isCreditRefusal', () => {
  it('knows the refusal for credit, and a billing error', () => {
    expect(isCreditRefusal(400, creditBody)).toBe(true)
    expect(isCreditRefusal(402, JSON.stringify({ error: { type: 'billing_error' } }))).toBe(true)
  })

  it('does not take another 400, another status or an unreadable body for it', () => {
    expect(isCreditRefusal(400, malformedBody)).toBe(false)
    expect(isCreditRefusal(401, creditBody)).toBe(false)
    expect(isCreditRefusal(429, creditBody)).toBe(false)
    expect(isCreditRefusal(500, creditBody)).toBe(false)
    expect(isCreditRefusal(400, 'Your credit balance is too low')).toBe(false)
    expect(isCreditRefusal(400, 'null')).toBe(false)
    expect(isCreditRefusal(400, '')).toBe(false)
  })
})

describe('refusalReason', () => {
  it('reads a 401 as a refused key, whatever the body, and a refusal for credit as credit', () => {
    expect(refusalReason(401, authBody)).toBe('auth')
    expect(refusalReason(401, '')).toBe('auth')
    expect(refusalReason(401, '{"error":{"type":"authentication_error"}}')).toBe('auth')
    expect(refusalReason(400, creditBody)).toBe('credit')
  })

  it('reads nothing else as a refusal', () => {
    expect(refusalReason(403, authBody)).toBeNull()
    expect(refusalReason(400, malformedBody)).toBeNull()
    expect(refusalReason(429, authBody)).toBeNull()
    expect(refusalReason(500, 'boom')).toBeNull()
  })
})

describe('refusalKey', () => {
  it('keeps the key Anthropic always had, and gives every other provider its own', () => {
    expect(refusalKey('anthropic')).toBe(ASSIST_PROVIDER_KEY)
    expect(refusalKey('openrouter')).toBe(`${ASSIST_PROVIDER_KEY}.openrouter`)
    expect(refusalKey('openrouter').startsWith(ASSIST_PROVIDER_KEY)).toBe(true)
  })
})

describe('watchedFetch', () => {
  it('records a refusal for credit, and hands the response on untouched', async () => {
    captureLogs()
    const { store, calls } = memoryStore()
    const response = await watchedFetch(
      'anthropic',
      store,
      answer(400, creditBody),
    )('https://api.anthropic.com/v1/messages', { headers: { 'x-api-key': KEY } })

    expect(response.status).toBe(400)
    expect(await response.text()).toBe(creditBody)
    expect(calls.map((c) => [c.kind, c.provider, c.reason])).toEqual([
      ['refused', 'anthropic', 'credit'],
    ])
    expect(logs).toEqual([
      JSON.stringify({ event: 'assist_provider_refused', provider: 'anthropic', reason: 'credit' }),
    ])
  })

  it('records a refused key, keeping nothing of what the provider said', async () => {
    captureLogs()
    const { store, calls } = memoryStore()
    const response = await watchedFetch(
      'openrouter',
      store,
      answer(401, authBody),
    )('https://openrouter.ai/api/v1/chat/completions', {
      headers: { authorization: `Bearer ${KEY}` },
    })

    expect(response.status).toBe(401)
    expect(await response.text()).toBe(authBody)
    expect(calls.map((c) => [c.kind, c.provider, c.reason])).toEqual([
      ['refused', 'openrouter', 'auth'],
    ])
    expect(logs).toEqual([
      JSON.stringify({ event: 'assist_provider_refused', provider: 'openrouter', reason: 'auth' }),
    ])
    const everything = JSON.stringify({ logs, calls })
    expect(everything).not.toContain('SENTINEL')
    expect(everything).not.toContain('User not found')
  })

  it("never lets one provider's answer clear another's refusal", async () => {
    const { store, current } = memoryStore()
    let clock = 1_000
    const now = () => new Date(clock)
    await watchedFetch('openrouter', store, answer(401, authBody), now)('u')
    await watchedFetch('anthropic', store, answer(400, creditBody), now)('u')
    clock = 2_000
    await watchedFetch('anthropic', store, answer(200, '{}'), now)('u')

    expect(current('anthropic')).toBeNull()
    expect(current('openrouter')?.reason).toBe('auth')
    clock = 3_000
    await watchedFetch('openrouter', store, answer(200, '{}'), now)('u')
    expect(current('openrouter')).toBeNull()
  })

  it('never logs the key or the body, and a refusal keeps only its classification', async () => {
    captureLogs()
    const { store, calls } = memoryStore()
    const call = watchedFetch('anthropic', store, answer(400, creditBody))
    await call('https://api.anthropic.com/v1/messages', { headers: { 'x-api-key': KEY } })
    await call('https://api.anthropic.com/v1/messages', { headers: { 'x-api-key': KEY } })

    const everything = JSON.stringify({ logs, calls })
    expect(everything).not.toContain('SENTINEL')
    expect(everything).not.toContain('credit balance')
  })

  it('records nothing for another error, which stays as it was', async () => {
    captureLogs()
    const { store, calls } = memoryStore()
    for (const [status, body] of [
      [400, malformedBody],
      [403, authBody],
      [500, 'boom'],
    ] as const) {
      const response = await watchedFetch('anthropic', store, answer(status, body))('u')
      expect(response.status).toBe(status)
      expect(await response.text()).toBe(body)
    }
    expect(calls).toEqual([])
    expect(logs).toEqual([])
  })

  it('clears a refusal once the provider answers, but not one recorded after that call started', async () => {
    const { store, current } = memoryStore()
    let clock = 1_000
    const now = () => new Date(clock)

    await watchedFetch('anthropic', store, answer(400, creditBody), now)('u')
    expect(current()).not.toBeNull()

    // A call that started before a newer refusal answers after it: the newer refusal stays.
    let release: () => void = () => {}
    const slow = watchedFetch(
      'anthropic',
      store,
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(new Response('{}', { status: 200 }))
        }),
      now,
    )('u')
    clock = 2_000
    await watchedFetch('anthropic', store, answer(400, creditBody), now)('u')
    clock = 3_000
    release()
    await slow
    expect(current()?.since.getTime()).toBe(1_000)

    clock = 4_000
    await watchedFetch('anthropic', store, answer(200, '{}'), now)('u')
    expect(current()).toBeNull()
  })

  it('does not fail the call when the store does', async () => {
    captureLogs()
    const broken: RefusalStore = {
      refused: async () => {
        throw new Error(`database down ${KEY}`)
      },
      accepted: async () => {
        throw new Error('database down')
      },
    }
    expect((await watchedFetch('anthropic', broken, answer(400, creditBody))('u')).status).toBe(400)
    expect((await watchedFetch('anthropic', broken, answer(200, '{}'))('u')).status).toBe(200)
    expect(logs.join('\n')).not.toContain('SENTINEL')
  })
})

describe('watchedProviders', () => {
  it('wraps the fetch of the watched providers only, keeping their profile', async () => {
    const { store, calls } = memoryStore()
    const builtins = Provider.builtins()
    const watched = watchedProviders(builtins, store)

    expect(watched.map((p) => p.name)).toEqual(builtins.map((p) => p.name))
    const openrouter = watched.find((p) => p.name === 'openrouter')
    if (openrouter?.kind !== 'model-provider') throw new Error('no openrouter provider')
    const anthropic = watched.find((p) => p.name === 'anthropic')
    if (anthropic?.kind !== 'model-provider') throw new Error('no anthropic provider')
    const original = builtins.find((p) => p.name === 'anthropic')
    if (original?.kind !== 'model-provider') throw new Error('no anthropic provider')
    expect({ ...anthropic.profile, transform: undefined }).toEqual({
      ...original.profile,
      transform: undefined,
    })
    for (const plugin of watched) {
      if (plugin.name !== 'anthropic' && plugin.name !== 'openrouter')
        expect(builtins).toContain(plugin)
    }

    vi.stubGlobal('fetch', answer(400, creditBody))
    try {
      const fetcher = anthropic.profile.transform?.fetch?.({ apiKey: KEY })
      await fetcher?.('https://api.anthropic.com/v1/messages')
    } finally {
      vi.unstubAllGlobals()
    }
    vi.stubGlobal('fetch', answer(401, authBody))
    try {
      const fetcher = openrouter.profile.transform?.fetch?.({ apiKey: KEY })
      await fetcher?.('https://openrouter.ai/api/v1/chat/completions')
    } finally {
      vi.unstubAllGlobals()
    }
    expect(calls.map((c) => [c.kind, c.provider, c.reason])).toEqual([
      ['refused', 'anthropic', 'credit'],
      ['refused', 'openrouter', 'auth'],
    ])
  })
})

describe('parseRefusal', () => {
  it('reads a stored refusal and refuses anything else', () => {
    const value = JSON.stringify({
      provider: 'anthropic',
      reason: 'credit',
      since: '2026-11-28T10:00:00.000Z',
    })
    expect(parseRefusal(value, new Date('2026-11-28T10:40:00.000Z'))).toEqual({
      provider: 'anthropic',
      reason: 'credit',
      since: '2026-11-28T10:00:00.000Z',
      lastAt: '2026-11-28T10:40:00.000Z',
    })
    expect(
      parseRefusal(
        JSON.stringify({
          provider: 'openrouter',
          reason: 'auth',
          since: '2026-12-12T08:00:00.000Z',
        }),
        undefined,
      ),
    ).toEqual({
      provider: 'openrouter',
      reason: 'auth',
      since: '2026-12-12T08:00:00.000Z',
      lastAt: '2026-12-12T08:00:00.000Z',
    })
    expect(parseRefusal(undefined, undefined)).toBeNull()
    expect(parseRefusal('not json', undefined)).toBeNull()
    expect(
      parseRefusal(JSON.stringify({ provider: 'anthropic', reason: 'other' }), undefined),
    ).toBeNull()
    expect(
      parseRefusal(JSON.stringify({ provider: 'anthropic', reason: 'credit' }), undefined),
    ).toBeNull()
  })
})
