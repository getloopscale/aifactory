import { route } from '@getloopscale/loopzero/server/define'

import { modeFromEnv } from '../../coordinator/mode'
import { getDb } from '../../db'
import { FACTORY_REPOSITORY } from '../../evals/cases'
import { dogfoodBoard } from '../../panel/dogfood-board'
import { ownerOnly } from '../../panel/policy'

export const GET = route()
  .policy(ownerOnly)
  .handler(async () =>
    dogfoodBoard(getDb(), FACTORY_REPOSITORY, {
      mode: modeFromEnv(process.env, 'FACTORY_DOGFOOD_MODE'),
      staging: Boolean(process.env.FACTORY_DOGFOOD_STAGING_URL?.trim()),
    }),
  )
  .build()
