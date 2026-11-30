import { and, asc, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm'

import type { Database } from '../db'
import { delivery, dogfoodFinding, dogfoodJourney, dogfoodRound, task } from '../db/schema'

import type { DogfoodMode, FiledBefore, RoundFacts } from './decide'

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

export type RoundRead = typeof dogfoodRound.$inferSelect

/** A round with its journeys and findings, oldest first. Throws for a round that does not exist. */
export async function roundProgress(db: Database, roundId: number) {
  const [round] = await db.select().from(dogfoodRound).where(eq(dogfoodRound.id, roundId))
  if (!round) throw new Error(`dogfooding round ${roundId} does not exist`)
  const journeys = await db
    .select()
    .from(dogfoodJourney)
    .where(eq(dogfoodJourney.roundId, roundId))
    .orderBy(asc(dogfoodJourney.id))
  const findings = await db
    .select()
    .from(dogfoodFinding)
    .where(eq(dogfoodFinding.roundId, roundId))
    .orderBy(asc(dogfoodFinding.id))
  return { round, journeys, findings }
}

type FindingRow = typeof dogfoodFinding.$inferSelect
export type FiledFinding = FindingRow & FiledBefore

/**
 * The findings earlier rounds of the repository filed (`filed`, `verified`, `reopened`), each with whether
 * GitHub says its issue is closed now. An issue that cannot be read fails the pass: a round never calls gone
 * what it did not read.
 */
export async function filedBefore(
  deps: {
    db: Database
    issueClosed: (repository: string, issueNumber: number) => Promise<boolean>
  },
  round: RoundRead,
): Promise<FiledFinding[]> {
  const rows = await deps.db
    .select({ finding: dogfoodFinding })
    .from(dogfoodFinding)
    .innerJoin(dogfoodRound, eq(dogfoodRound.id, dogfoodFinding.roundId))
    .where(
      and(
        eq(dogfoodRound.repository, round.repository),
        ne(dogfoodFinding.roundId, round.id),
        inArray(dogfoodFinding.state, ['filed', 'verified', 'reopened']),
        isNotNull(dogfoodFinding.issueNumber),
      ),
    )
    .orderBy(asc(dogfoodFinding.id))
  const filed: FiledFinding[] = []
  for (const { finding } of rows) {
    filed.push({
      ...finding,
      state: finding.state as FiledBefore['state'],
      issueClosed: await deps.issueClosed(round.repository, finding.issueNumber!),
    })
  }
  return filed
}
