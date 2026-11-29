import { defineCron } from '@getloopscale/loopzero/server/cron'

import { modeFromEnv } from '../coordinator/mode'
import { getDb } from '../db'
import { dogfoodPass } from '../dogfood/apply'
import { FACTORY_REPOSITORY } from '../evals/cases'
import { mainProcessOnly } from '../factory/worker-only'

/**
 * Opens a dogfooding round for the newest release of the factory's own repository that has none (`dogfood/`,
 * ADR 0015; `FACTORY_DOGFOOD_MODE`: `off`, `trial` by default, `auto`). A round is opened only when
 * `FACTORY_DOGFOOD_STAGING_URL` names the staging panel: without a staging there is nowhere to run it. It
 * calls nothing outside the database.
 */
export default defineCron('dogfood', {
  schedule: '*/5 * * * *',
  concurrency: 'forbid',
  handler: mainProcessOnly(async () => {
    const mode = modeFromEnv(process.env, 'FACTORY_DOGFOOD_MODE')
    if (mode === 'off') return
    const stagingUrl = process.env.FACTORY_DOGFOOD_STAGING_URL?.trim() || undefined
    const result = await dogfoodPass(getDb(), FACTORY_REPOSITORY, { mode, stagingUrl })
    if (result.started) {
      console.log(JSON.stringify({ event: 'dogfood_round_started', mode, ...result.started }))
    }
  }),
})
