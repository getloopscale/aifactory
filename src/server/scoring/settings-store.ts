import { eq, sql } from 'drizzle-orm'

import type { Database } from '../db'
import { scorerBackfill, setting } from '../db/schema'

import type { ScorerKey } from './scorers'
import {
  parseSaved,
  resolve,
  withChange,
  type SavedSettings,
  type Settings,
  type SettingsChange,
} from './settings'

/** The self-improvement settings in `setting`, so the main process and the panel read the same ones (#1101). */
export const SETTINGS_KEY = 'self_improvement.settings'

export async function readSaved(db: Database): Promise<SavedSettings> {
  const [row] = await db.select().from(setting).where(eq(setting.key, SETTINGS_KEY))
  return parseSaved(row?.value)
}

/** The settings in force: what was saved over what the environment says. */
export const readSettings = async (
  db: Database,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Settings> => resolve(await readSaved(db), env)

/** Applies a change to what is saved and answers the settings then in force. */
export async function saveSettings(
  db: Database,
  change: SettingsChange,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<Settings> {
  // Two saves at once each change one field: the read and the write are one transaction under a lock, so
  // neither starts from what the other is about to replace.
  const saved = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${SETTINGS_KEY}))`)
    const next = withChange(await readSaved(tx as unknown as Database), change)
    const value = JSON.stringify(next)
    await tx
      .insert(setting)
      .values({ key: SETTINGS_KEY, value, updatedAt: now })
      .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: now } })
    return next
  })
  return resolve(saved, env)
}

export type BackfillRequest = { scorer: ScorerKey; from: Date; to: Date; sample: number }

/** Records a backfill the owner confirmed; the cron takes it from its next pass on. */
export async function requestBackfill(db: Database, request: BackfillRequest): Promise<number> {
  const [row] = await db
    .insert(scorerBackfill)
    .values({
      scorer: request.scorer,
      fromAt: request.from,
      toAt: request.to,
      sample: request.sample,
    })
    .returning({ id: scorerBackfill.id })
  return row!.id
}
