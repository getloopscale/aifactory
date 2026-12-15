import { coordinatorModel } from '../factory/models'

/**
 * The model the judges run on by default: `FACTORY_SCORER_MODEL`, or the coordinator's. It is a setting of its
 * own so the judge is not the model whose work it judges.
 */
export const scorerModel = (env: NodeJS.ProcessEnv = process.env) =>
  env.FACTORY_SCORER_MODEL || coordinatorModel(env)
