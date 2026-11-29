import { defineCron } from '@getloopscale/loopzero/server/cron'

import { getDb } from '../db'
import { mainProcessOnly } from '../factory/worker-only'
import { pruneIgnored } from '../ingest/prune'

/** Deletes the ignored deliveries older than the catch-up window, once a day. */
export default defineCron('prune-ingress', {
  schedule: '37 3 * * *',
  concurrency: 'forbid',
  // A worker-only process leaves the crons to the main one (see worker-only.ts).
  handler: mainProcessOnly(async () => {
    const deleted = await pruneIgnored(getDb())
    if (deleted > 0) console.log(JSON.stringify({ event: 'prune_ingress', deleted }))
  }),
})
