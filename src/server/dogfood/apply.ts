import type { Database } from '../db'
import { dogfoodJourney, dogfoodRound } from '../db/schema'

import { decideRound, type DogfoodMode, type RoundDecision } from './decide'
import { roundFacts } from './facts'
import { JOURNEYS, type Journey } from './journeys'

/** The only module of dogfooding with side effects. It merges nothing and opens no pull request. */

export type StartedRound = { id: number; tag: string; skipped: string[] }

/**
 * Opens the round a decision asks for, with every journey planned and its oracle copied, in one transaction.
 * Returns nothing when another pass opened a round first: the repository has one round per tag and one
 * running, and the indexes say so, not this function.
 */
export async function startRound(
  db: Database,
  repository: string,
  mode: Exclude<DogfoodMode, 'off'>,
  decision: Extract<RoundDecision, { action: 'start' }>,
  journeys: readonly Journey[] = JOURNEYS,
): Promise<StartedRound | undefined> {
  return db.transaction(async (tx) => {
    const [round] = await tx
      .insert(dogfoodRound)
      .values({
        repository,
        tag: decision.release.tag,
        sha: decision.release.sha,
        mode,
        skippedTags: decision.skipped,
      })
      .onConflictDoNothing()
      .returning({ id: dogfoodRound.id })
    if (!round) return undefined
    await tx
      .insert(dogfoodJourney)
      .values(journeys.map((j) => ({ roundId: round.id, journey: j.key, oracle: j.oracle })))
    return { id: round.id, tag: decision.release.tag, skipped: decision.skipped }
  })
}

export type DogfoodPass =
  | { started: StartedRound }
  | { started: null; reason: Extract<RoundDecision, { action: 'none' }>['reason'] | 'lost_race' }

/** One pass: read, decide, and open the round when the newest release has none. */
export async function dogfoodPass(
  db: Database,
  repository: string,
  env: { mode: DogfoodMode; stagingUrl: string | undefined },
): Promise<DogfoodPass> {
  const decision = decideRound(await roundFacts(db, repository, env))
  if (decision.action === 'none' || env.mode === 'off') {
    return { started: null, reason: decision.action === 'none' ? decision.reason : 'off' }
  }
  const started = await startRound(db, repository, env.mode, decision)
  return started ? { started } : { started: null, reason: 'lost_race' }
}
