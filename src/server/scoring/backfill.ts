import { z } from 'zod'

import type { ScorerBackfillPreview } from '../../shared/panel'
import type { Database } from '../db'

import { backfillPreview } from './decide'
import { averageCost, judgeableBetween } from './facts'
import { SCORER_KEYS, scorerOf } from './scorers'
import { Sample } from './settings'
import { requestBackfill } from './settings-store'

/** The longest period one backfill covers: a longer one is asked for in parts. */
export const BACKFILL_DAYS_MAX = 92

/** A backfill as the owner asks for it: a scorer, a period and the share of its passes to judge (#1101). */
export const BackfillBody = z
  .object({
    scorer: z.enum(SCORER_KEYS),
    from: z.coerce.date(),
    to: z.coerce.date(),
    sample: Sample.min(1),
  })
  .strict()
  .refine((body) => body.from < body.to, {
    message: 'the period ends before it starts',
    path: ['to'],
  })
  .refine((body) => body.to.getTime() - body.from.getTime() <= BACKFILL_DAYS_MAX * 86_400_000, {
    message: `a period covers ${BACKFILL_DAYS_MAX} days at most`,
    path: ['to'],
  })
export type BackfillBody = z.infer<typeof BackfillBody>

/** What the request would do, read now and changing nothing. */
export async function previewBackfill(
  db: Database,
  body: BackfillBody,
  now = new Date(),
): Promise<ScorerBackfillPreview> {
  const scorer = scorerOf(body.scorer)!
  const { passes, judged } = await judgeableBetween(db, body.from, body.to, now)
  const preview = backfillPreview(passes, judged, scorer, body.sample)
  const each = await averageCost(db, scorer.key)
  return { ...preview, estimatedUsd: each === null ? null : each * preview.adds }
}

/** Records the request and answers its id with what it would do. */
export async function confirmBackfill(db: Database, body: BackfillBody, now = new Date()) {
  const preview = await previewBackfill(db, body, now)
  const id = await requestBackfill(db, body)
  return { id, ...preview }
}
