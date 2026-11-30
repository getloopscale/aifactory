import { route } from '@getloopscale/loopzero/server/define'

import { modeFromEnv } from '../../coordinator/mode'
import { getDb } from '../../db'
import { stagingFromEnv } from '../../dogfood/deps'
import { FACTORY_REPOSITORY } from '../../evals/cases'
import { dogfoodBoard } from '../../panel/dogfood-board'
import { ownerOnly } from '../../panel/policy'

export const GET = route()
  .policy(ownerOnly)
  .handler(async () =>
    dogfoodBoard(getDb(), FACTORY_REPOSITORY, {
      mode: modeFromEnv(process.env, 'FACTORY_DOGFOOD_MODE'),
      staging: stagingFromEnv(process.env) !== undefined,
    }),
  )
  .build()
