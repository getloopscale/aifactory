import { desc, sql } from 'drizzle-orm'

import type { Database } from '../db'
import { ingress } from '../db/schema'
import type { WebhookDeliveryView } from '../../shared/panel'

/** The newest `ingress` row of a repository, its name matched without case, as GitHub may change it. */
export const deliveryQuery = (db: Database, fullName: string) =>
  db
    .select({ event: ingress.event, receivedAt: ingress.receivedAt })
    .from(ingress)
    .where(sql`lower(${ingress.repository}) = ${fullName.toLowerCase()}`)
    .orderBy(desc(ingress.receivedAt), desc(ingress.id))
    .limit(1)

/** Only the event and when it arrived: the onboarding needs no payload, and the payload is a stranger's text. */
export const toDeliveryView = (
  rows: { event: string; receivedAt: Date }[],
): WebhookDeliveryView => {
  const row = rows[0]
  return { delivery: row ? { event: row.event, receivedAt: row.receivedAt.toISOString() } : null }
}

/** The newest delivery GitHub made for the repository, or none. */
export const latestDelivery = async (
  db: Database,
  fullName: string,
): Promise<WebhookDeliveryView> => toDeliveryView(await deliveryQuery(db, fullName))
