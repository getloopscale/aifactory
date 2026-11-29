import { ACCEPTANCE_INSTRUCTIONS, READINESS_INSTRUCTIONS } from '../agents/prompts/readiness'
import { oneShotAssistant, type AssistantSpec, type OneShot } from '../factory/assistant'
import { coordinatorModel } from '../factory/models'

/** A model that reads one queued issue and answers whether it is ready, with what the answer cost. */
export type ReadinessJudge = OneShot

/**
 * The judge as an assistant: no tools at all. It reads an issue body anybody may have written and answers in
 * one round, where a tool's result never comes back, so it gets no knowledge tool either (#843).
 */
export const READINESS_JUDGE_SPEC: AssistantSpec = {
  system: READINESS_INSTRUCTIONS,
  tools: {},
  asks: {},
  knowledge: false,
}

/** The most one verdict may spend. */
const JUDGE_BUDGET_USD = 0.25

/**
 * The judge on a model, built by `buildAssistant`. It runs with nobody watching, like the coordinator's
 * drafter, so it uses the coordinator's model (`FACTORY_COORDINATOR_MODEL`).
 */
export function modelReadinessJudge(model: string = coordinatorModel()): ReadinessJudge {
  return oneShotAssistant('readiness-judge', model, READINESS_JUDGE_SPEC, JUDGE_BUDGET_USD)
}

/** A model that drafts the acceptance criteria an issue lacks. */
export type AcceptanceDrafter = OneShot

/** The drafter as an assistant: like the judge, no tools at all, since it answers in one round (#910). */
export const ACCEPTANCE_DRAFTER_SPEC: AssistantSpec = {
  system: ACCEPTANCE_INSTRUCTIONS,
  tools: {},
  asks: {},
  knowledge: false,
}

/** The drafter on a model, built by `buildAssistant` like the judge. */
export function modelAcceptanceDrafter(model: string = coordinatorModel()): AcceptanceDrafter {
  return oneShotAssistant('acceptance-drafter', model, ACCEPTANCE_DRAFTER_SPEC, JUDGE_BUDGET_USD)
}
