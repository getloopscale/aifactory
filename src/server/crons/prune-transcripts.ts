import { defineCron } from '@getloopscale/loopzero/server/cron'

import { getDb } from '../db'
import { pruneRetained, TRANSCRIPT_RETENTION_DAYS } from '../factory/transcript-store'
import { mainProcessOnly } from '../factory/worker-only'

/** Deletes the agents' steps older than the retention, once a day. */
export default defineCron('prune-transcripts', {
  schedule: '17 3 * * *',
  concurrency: 'forbid',
  // A worker-only process leaves the crons to the main one (see worker-only.ts).
  handler: mainProcessOnly(async () => {
    const { steps: deleted, artifacts } = await pruneRetained(getDb())
    if (deleted > 0 || artifacts > 0) {
      console.log(
        JSON.stringify({
          event: 'prune_transcripts',
          deleted,
          artifacts,
          retentionDays: TRANSCRIPT_RETENTION_DAYS,
        }),
      )
    }
  }),
})
