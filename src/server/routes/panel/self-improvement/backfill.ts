import { route } from '@getloopscale/loopzero/server/define'

import { getDb } from '../../../db'
import { ownerOnly } from '../../../panel/policy'
import { BackfillBody, confirmBackfill } from '../../../scoring/backfill'

/** Queues the judging of a period's passes with one scorer; the cron takes it a few verdicts a pass. */
export const POST = route()
  .policy(ownerOnly)
  .body(BackfillBody)
  .handler(async ({ body }) => confirmBackfill(getDb(), body))
  .build()
