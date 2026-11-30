import { route } from '@getloopscale/loopzero/server/define'

import { modeFromEnv } from '../../coordinator/mode'
import { getDb } from '../../db'
import { FACTORY_REPOSITORY } from '../../evals/cases'
import { ownerOnly } from '../../panel/policy'
import { selfImprovementBoard } from '../../panel/self-improvement-board'
import { sampleRate } from '../../scoring/decide'
import { scorerModel } from '../../scoring/judge'

export const GET = route()
  .policy(ownerOnly)
  .handler(async () =>
    selfImprovementBoard(getDb(), {
      mode: modeFromEnv(process.env, 'FACTORY_SELF_IMPROVEMENT_MODE'),
      sample: sampleRate(process.env),
      judgeModel: scorerModel(),
      repository: FACTORY_REPOSITORY,
    }),
  )
  .build()
