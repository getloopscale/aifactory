import { and, desc, eq } from 'drizzle-orm'

import type { Database } from '../db'
import { delivery, dogfoodRound, task } from '../db/schema'

import type { DogfoodMode, RoundFacts } from './decide'

/** Reads what `decide.ts` decides over, and decides nothing. */

/** How many of the newest releases are read: a round names the untested ones among them. */
const RELEASES_READ = 20

/**
 * What the next round depends on: the newest releases the factory delivered for `repository` (one per tag,
 * the earliest delivery of each), the tags that already have a round and whether one still runs.
 */
export async function roundFacts(
  db: Database,
  repository: string,
  env: { mode: DogfoodMode; stagingUrl: string | undefined },
): Promise<RoundFacts> {
  const delivered = await db
    .select({ tag: delivery.tag, sha: delivery.sha, at: delivery.at })
    .from(delivery)
    .innerJoin(task, eq(task.id, delivery.taskId))
    .where(and(eq(task.repository, repository), eq(delivery.kind, 'release')))
    .orderBy(desc(delivery.at))
    .limit(RELEASES_READ * 10)
  const byTag = new Map<string, { tag: string; sha: string; at: Date }>()
  // Newest first, so the last row written for a tag is its earliest delivery: when the release came out.
  for (const row of delivered) byTag.set(row.tag, row)
  const releases = [...byTag.values()]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, RELEASES_READ)
  const rounds = await db
    .select({ tag: dogfoodRound.tag, state: dogfoodRound.state })
    .from(dogfoodRound)
    .where(eq(dogfoodRound.repository, repository))
  return {
    mode: env.mode,
    stagingUrl: env.stagingUrl,
    releases,
    tested: rounds.map((round) => round.tag),
    running: rounds.some((round) => round.state === 'running'),
  }
}
