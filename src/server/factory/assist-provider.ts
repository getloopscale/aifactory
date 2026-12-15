// The model providers of the panel's assistants, watched at their one seam: the fetch of each provider profile.
//
// The framework drops the provider's answer on the way to the page: a refusal for credit reaches the stream as
// `Anthropic API error: invalid_request (HTTP 400)` and the page as "An error occurred." (the SDK masks every code
// but a missing or malformed key, getloopscale/loopzero has no hook for an agent's provider failure). The profile's
// `transform.fetch` sees the response before the SDK reads it, so the factory classifies it there, keeps only that
// classification and hands the response on untouched. Nothing of the body, and never the key, is kept or logged.
// A key the provider refuses (#1137) is watched the same way: the judges, the drafter and the coordinator on
// OpenRouter failed for days with `auth_failed (HTTP 401)` and only the service log said so.
import type { Plugin } from 'loopzero-agents'
import { and, eq, like, lt } from 'drizzle-orm'

import type { AssistProviderRefusal, AssistRefusalReason } from '../../shared/panel'
import { getDb, type Database } from '../db'
import { setting } from '../db/schema'

export const ASSIST_PROVIDER_KEY = 'assist.provider_refusal'

/**
 * The providers the factory watches: the assistants' default (`assistModel`) and OpenRouter, which the chat, the
 * guides, the coordinator, the readiness judge and the scorers run on.
 */
export const WATCHED_PROVIDERS = ['anthropic', 'openrouter'] as const

/**
 * Where a provider's refusal is kept: one row of `setting` for each provider, so an answer of one never clears the
 * refusal of another. Anthropic, watched first, keeps the key it always had.
 */
export const refusalKey = (provider: string) =>
  provider === 'anthropic' ? ASSIST_PROVIDER_KEY : `${ASSIST_PROVIDER_KEY}.${provider}`

/**
 * Anthropic refusing for the account's credit: `invalid_request_error` with "Your credit balance is too low to
 * access the Anthropic API", or a `billing_error`. Any other answer, a 400 among them, is not this one.
 */
export function isCreditRefusal(status: number, body: string): boolean {
  if (status !== 400 && status !== 402) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return false
  }
  const error = (parsed as { error?: { type?: unknown; message?: unknown } } | null)?.error
  if (error?.type === 'billing_error') return true
  return typeof error?.message === 'string' && /credit balance is too low/i.test(error.message)
}

/**
 * A provider refusing the key itself: HTTP 401, whatever the body says (OpenRouter's `User not found`,
 * Anthropic's `authentication_error`). A 403 is not this one: OpenRouter answers it for a moderated prompt.
 */
export const isAuthRefusal = (status: number): boolean => status === 401

/** What a refused call was refused for, or nothing for any other answer. */
export function refusalReason(status: number, body: string): AssistRefusalReason | null {
  if (isAuthRefusal(status)) return 'auth'
  return isCreditRefusal(status, body) ? 'credit' : null
}

/** Where the refusal is kept, so every process reads the same one. */
export type RefusalStore = {
  /** The provider refused for `reason` at `at`. */
  refused: (provider: string, at: Date, reason: AssistRefusalReason) => Promise<void>
  /** The provider answered a call that started at `startedAt`: a refusal recorded before it is over. */
  accepted: (provider: string, startedAt: Date) => Promise<void>
}

/**
 * The fetch of a watched provider: the call goes out as it came, the response comes back as it came, and on the
 * way the store learns whether the provider refused the key, refused for credit, or answered.
 */
export function watchedFetch(
  provider: string,
  store: RefusalStore,
  base: typeof fetch = fetch,
  now: () => Date = () => new Date(),
): typeof fetch {
  return async (input, init) => {
    const startedAt = now()
    const response = await base(input, init)
    try {
      if (response.ok) await store.accepted(provider, startedAt)
      else {
        const reason = refusalReason(response.status, await response.clone().text())
        if (reason) {
          await store.refused(provider, now(), reason)
          console.log(JSON.stringify({ event: 'assist_provider_refused', provider, reason }))
        }
      }
    } catch (error) {
      // The watch never fails the call: a store that is down only leaves the health page behind.
      console.error(
        JSON.stringify({
          event: 'assist_provider_watch_failed',
          provider,
          error: error instanceof Error ? error.name : 'unknown',
        }),
      )
    }
    return response
  }
}

type Stored = { provider: string; reason: AssistRefusalReason; since: string }

const REASONS: readonly AssistRefusalReason[] = ['credit', 'auth']

/**
 * The refusals kept in `setting`, one row per provider. A repeated refusal keeps when it started and why, and moves
 * `updated_at`; an answer clears only its own provider's refusal, and only one recorded before its own call started,
 * so an older success never clears a newer refusal.
 */
export function settingStore(db: () => Database = getDb): RefusalStore {
  return {
    async refused(provider, at, reason) {
      const value = JSON.stringify({ provider, reason, since: at.toISOString() })
      await db()
        .insert(setting)
        .values({ key: refusalKey(provider), value, updatedAt: at })
        .onConflictDoUpdate({ target: setting.key, set: { updatedAt: at } })
    },
    async accepted(provider, startedAt) {
      const ended = await db()
        .delete(setting)
        .where(and(eq(setting.key, refusalKey(provider)), lt(setting.updatedAt, startedAt)))
        .returning({ value: setting.value })
      if (ended.length > 0) {
        console.log(JSON.stringify({ event: 'assist_provider_accepted', provider }))
      }
    },
  }
}

/** What the health page says of a stored refusal; anything unreadable is nothing. */
export function parseRefusal(
  value: string | undefined,
  lastAt: Date | undefined,
): AssistProviderRefusal | null {
  if (!value) return null
  try {
    const stored = JSON.parse(value) as Partial<Stored>
    if (typeof stored.provider !== 'string') return null
    if (!REASONS.includes(stored.reason as AssistRefusalReason)) return null
    if (typeof stored.since !== 'string') return null
    return {
      provider: stored.provider,
      reason: stored.reason as AssistRefusalReason,
      since: stored.since,
      lastAt: (lastAt ?? new Date(stored.since)).toISOString(),
    }
  } catch {
    return null
  }
}

/** The refusals in force, one per provider, oldest first: for the health page, the inbox and its pushes. */
export async function readRefusals(db: Database): Promise<AssistProviderRefusal[]> {
  const rows = await db
    .select()
    .from(setting)
    .where(like(setting.key, `${ASSIST_PROVIDER_KEY}%`))
  return rows
    .map((row) => parseRefusal(row.value, row.updatedAt ?? undefined))
    .filter((r): r is AssistProviderRefusal => r !== null)
    .sort((a, b) => a.since.localeCompare(b.since) || a.provider.localeCompare(b.provider))
}

/**
 * The provider plugins of an assistant: every builtin, with the watched ones' fetch wrapped. The plugin's profile
 * replaces the builtin of the same name for the run, so every assistant hands over the same one.
 */
export function watchedProviders(
  plugins: Plugin[],
  store: RefusalStore = settingStore(),
): Plugin[] {
  return plugins.map((plugin) => {
    if (plugin.kind !== 'model-provider') return plugin
    const provider = plugin.profile.name
    if (!(WATCHED_PROVIDERS as readonly string[]).includes(provider)) return plugin
    const own = plugin.profile.transform
    return {
      ...plugin,
      profile: {
        ...plugin.profile,
        transform: {
          ...own,
          fetch: (ctx) => watchedFetch(provider, store, own?.fetch?.(ctx)),
        },
      },
    }
  })
}
