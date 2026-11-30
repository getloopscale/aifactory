import { route } from '@getloopscale/loopzero/server/define'

import { getDb } from '../../../../db'
import { ownerOnly } from '../../../../panel/policy'
import { BackfillBody, previewBackfill } from '../../../../scoring/backfill'

/** What a backfill would judge and cost, before the owner confirms it. It changes nothing. */
export const POST = route()
  .policy(ownerOnly)
  .body(BackfillBody)
  .handler(async ({ body }) => previewBackfill(getDb(), body))
  .build()
