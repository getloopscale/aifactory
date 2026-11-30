import { scorerInstructions } from '../agents/prompts/scorers'
import { oneShotAssistant, type AssistantSpec, type OneShot } from '../factory/assistant'
import { coordinatorModel } from '../factory/models'

import { SCORERS, type Scorer, type ScorerKey } from './scorers'

/** A model that reads one finished pass and answers one label, with what the answer cost. */
export type ScorerJudge = OneShot

/**
 * Each scorer's judge as an assistant: no tools at all. It reads a transcript that holds text anybody may have
 * written and answers in one round, so it gets no knowledge tool either (#910).
 */
const spec = (scorer: Scorer): AssistantSpec => ({
  system: scorerInstructions(scorer),
  tools: {},
  asks: {},
  knowledge: false,
})

export const SCORER_SPECS: Record<ScorerKey, AssistantSpec> = Object.fromEntries(
  SCORERS.map((scorer) => [scorer.key, spec(scorer)]),
) as Record<ScorerKey, AssistantSpec>

/** The most one verdict may spend. */
const JUDGE_BUDGET_USD = 0.25

/**
 * The model the judges run on: `FACTORY_SCORER_MODEL`, or the coordinator's. It is a setting of its own so the
 * judge is not the model whose work it judges.
 */
export const scorerModel = (env: NodeJS.ProcessEnv = process.env) =>
  env.FACTORY_SCORER_MODEL || coordinatorModel(env)

/** The judges on a model, one per scorer, each built once. */
export function modelScorerJudges(model: string = scorerModel()): (key: ScorerKey) => ScorerJudge {
  const built = new Map<ScorerKey, ScorerJudge>()
  return (key) => {
    let judge = built.get(key)
    if (!judge) {
      judge = oneShotAssistant(`scorer-${key}`, model, SCORER_SPECS[key], JUDGE_BUDGET_USD)
      built.set(key, judge)
    }
    return judge
  }
}
