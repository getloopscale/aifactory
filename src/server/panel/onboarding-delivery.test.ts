import { drizzle } from 'drizzle-orm/node-postgres'
import { evaluateRoutePolicy, type RoutePolicy } from 'loopzero/server/define'
import pg from 'pg'
import { describe, expect, it } from 'vitest'

import * as schema from '../db/schema'
import { GET } from '../routes/panel/repositories/[owner]/[name]/delivery'

import { deliveryQuery, toDeliveryView } from './onboarding-delivery'

// A pool that is never connected: the query is only built and read.
const db = drizzle(new pg.Pool(), { schema })

describe('the newest delivery of a repository', () => {
  it('reads only the event and the time of the newest ingress row of that repository', () => {
    const { sql, params } = deliveryQuery(db, 'Me/App').toSQL()
    expect(sql).toContain('select "event", "received_at" from "ingress"')
    expect(sql).toContain('lower("ingress"."repository") = $1')
    expect(sql).toContain('order by "ingress"."received_at" desc, "ingress"."id" desc')
    expect(sql).toContain('limit $2')
    expect(sql).not.toContain('payload')
    expect(params).toEqual(['me/app', 1])
  })

  it('answers the event and its time, or none', () => {
    expect(
      toDeliveryView([{ event: 'issues', receivedAt: new Date('2026-12-15T10:00:00.000Z') }]),
    ).toEqual({ delivery: { event: 'issues', receivedAt: '2026-12-15T10:00:00.000Z' } })
    expect(toDeliveryView([])).toEqual({ delivery: null })
  })
})

describe('GET /api/panel/repositories/:owner/:name/delivery', () => {
  const policy = GET.policy as RoutePolicy<unknown, unknown, unknown>
  const input = (subject: { id: string } | null) => ({
    subject,
    query: {},
    body: {},
    params: { owner: 'me', name: 'app' },
  })

  it('refuses a caller without the owner session', async () => {
    expect(await evaluateRoutePolicy(policy, input(null))).toEqual({
      allowed: false,
      reason: 'sign in to the panel',
    })
  })

  it('lets the owner in', async () => {
    expect(await evaluateRoutePolicy(policy, input({ id: 'owner' }))).toEqual({ allowed: true })
  })
})
