import { generateKeyPairSync } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { Database } from '../db'
import { createGithubApp, type FetchLike } from '../github/app'

import { catchUp } from './catch-up'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const NOW = new Date('2026-11-04T12:00:00Z')

/** A database that has recorded nothing and accepts every write: only the delivery log matters here. */
const emptyDb = {
  select: () => ({ from: () => ({ where: async () => [] }) }),
  insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }),
} as unknown as Database

describe('catching up past the first pages of the delivery log', () => {
  it('redelivers a failure on the fifth page when every page is inside the window', async () => {
    const asked: string[] = []
    const fetch: FetchLike = async (url, init) => {
      if (init?.method === 'POST') {
        asked.push(url)
        return new Response('{}', { status: 202 })
      }
      const page = Number(/cursor=(\d+)/.exec(url)?.[1] ?? '1')
      const rows = Array.from({ length: 100 }, (_, i) => {
        const n = (page - 1) * 100 + i + 1
        return {
          id: n,
          guid: `g-${n}`,
          // Newest first, one minute apart: the 500th is under nine hours old.
          delivered_at: new Date(NOW.getTime() - (n + 1) * 60_000).toISOString(),
          status_code: n === 450 ? 502 : 200,
          event: 'check_run',
        }
      })
      return Response.json(rows, {
        headers:
          page < 5
            ? {
                link: `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=${page + 1}>; rel="next"`,
              }
            : {},
      })
    }
    const app = createGithubApp({ appId: '1', privateKey, fetch, wait: async () => {} })

    const result = await catchUp({ db: emptyDb, app, now: () => NOW })

    expect(result.redelivered).toEqual(['g-450'])
    expect(asked).toEqual(['https://api.github.com/app/hook/deliveries/450/attempts'])
  })
})
