import {
  explorationPrompt,
  journeyPrompt,
  reproducePrompt,
  type Staging,
} from '../agents/prompts/dogfood'

import { parseExploration, parseJourney, parseReproduction, type SeenFinding } from './answer'
import {
  endJourney,
  recordReproduction,
  reportFinding,
  settleRound,
  startJourney,
  type SettleDeps,
  type Settled,
} from './apply'
import { roundProgress } from './facts'
import { JOURNEYS, type Journey } from './journeys'

/**
 * Runs a round (ADR 0015): one agent per journey, one that explores, a second agent over every finding, and
 * then `settleRound`. It decides nothing of its own: what an agent answered is read by `answer.ts`, recorded by
 * `apply.ts` and decided over by `decide.ts`. An agent that did not answer leaves its journey `unknown` and its
 * finding not reproduced, never a guess.
 */

/** What one agent pass ended with: its last words, or why it has none. */
export type AgentRun = { ok: true; answer: string } | { ok: false; reason: string }

export type RoundDeps = SettleDeps & {
  staging: Staging
  /** One agent pass on staging in a sandbox of its own, with nothing kept from another pass. */
  agent: (prompt: string, label: string) => Promise<AgentRun>
  journeys?: readonly Journey[]
}

/** The role exploration findings are filed under. */
export const EXPLORER = 'explorer'

const NO_ANSWER = 'The agent did not end with the answer asked for.'

async function report(deps: RoundDeps, roundId: number, source: string, seen: SeenFinding[]) {
  for (const finding of seen) await reportFinding(deps.db, roundId, { source, ...finding })
}

/** A failed journey whose agent named no finding is one itself: the oracle against what was seen. */
const ofJourney = (journey: Journey, observed: string): SeenFinding => ({
  title: `${journey.title}: the journey did not end as it must`,
  severity: 'high',
  steps: journey.steps.map((step, at) => `${at + 1}. ${step}`).join('\n'),
  expected: journey.oracle,
  actual: observed,
})

async function runJourney(deps: RoundDeps, roundId: number, journey: Journey) {
  await startJourney(deps.db, roundId, journey.key)
  const run = await deps.agent(journeyPrompt(deps.staging, journey), `journey:${journey.key}`)
  const answer = run.ok ? parseJourney(run.answer) : undefined
  if (!answer) {
    const observed = run.ok ? NO_ANSWER : `The agent did not finish: ${run.reason}`
    await endJourney(deps.db, roundId, journey.key, { passed: undefined, observed })
    return
  }
  const seen =
    !answer.passed && answer.findings.length === 0
      ? [ofJourney(journey, answer.observed)]
      : answer.findings
  await report(deps, roundId, journey.key, seen)
  await endJourney(deps.db, roundId, journey.key, answer)
}

/** Whether the explorer answered: only then may its role vouch for a finding being gone. */
async function explore(deps: RoundDeps, roundId: number, journeys: readonly Journey[]) {
  const run = await deps.agent(explorationPrompt(deps.staging, journeys), EXPLORER)
  const seen = run.ok ? parseExploration(run.answer) : undefined
  if (!seen) return false
  await report(deps, roundId, EXPLORER, seen)
  return true
}

async function reproduce(deps: RoundDeps, roundId: number) {
  const { findings } = await roundProgress(deps.db, roundId)
  for (const finding of findings.filter((f) => f.state === 'found')) {
    const run = await deps.agent(reproducePrompt(deps.staging, finding), `reproduce:${finding.id}`)
    const verdict = run.ok ? parseReproduction(run.answer) : undefined
    const observed = verdict?.observed ?? (run.ok ? NO_ANSWER : run.reason)
    await recordReproduction(deps.db, finding.id, {
      reproduced: verdict?.reproduced ?? false,
      evidence: [{ kind: 'second_pass', observed }],
    })
  }
}

/**
 * Runs what is left of a round and settles it. A journey that already ended is not run again, so a job
 * delivered twice goes on from where the first stopped; one left `running` by a worker that stopped runs again.
 */
export async function runRound(deps: RoundDeps, roundId: number): Promise<Settled> {
  const journeys = deps.journeys ?? JOURNEYS
  const { round, journeys: rows } = await roundProgress(deps.db, roundId)
  if (round.state !== 'running') {
    throw new Error(`dogfooding round ${roundId} already ended as ${round.state}`)
  }
  const open = new Set(
    rows.filter((j) => j.state === 'planned' || j.state === 'running').map((j) => j.journey),
  )
  for (const journey of journeys.filter((j) => open.has(j.key))) {
    await runJourney(deps, roundId, journey)
  }
  const explored = await explore(deps, roundId, journeys)
  await reproduce(deps, roundId)
  return settleRound(deps, roundId, { explored: true, cleanRoles: explored ? [EXPLORER] : [] })
}
