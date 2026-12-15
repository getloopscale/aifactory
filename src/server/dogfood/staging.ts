import { execFile } from 'node:child_process'
import { join } from 'node:path'

/**
 * Before a round's first agent, staging is moved to the round's release and must serve the commit of its tag
 * (#1143). A staging that serves another build, or will not say which, makes every finding describe code the
 * round is not about, so the round ends `incomplete` with the reason instead.
 */

/** How long staging has to answer with the tag's commit after a deploy restarted it. */
export const HEALTH_WAIT_MS = 120_000
/** One read of `/api/health`. */
export const HEALTH_READ_MS = 5_000
/** A deploy installs and builds a release: long, but not unbounded. */
export const DEPLOY_LIMIT_MS = 30 * 60_000

export type Served = { commit: string | null } | { error: string }

export type PreflightDeps = {
  /** Moves staging to the tag; nothing when no staging checkout is configured. Throws with why it failed. */
  deploy?: (tag: string) => Promise<void>
  /** What staging's `/api/health` says it serves. */
  served: () => Promise<Served>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
}

const short = (sha: string) => sha.slice(0, 12)

/** Why staging does not serve `sha`, or nothing when it does. An unknown commit is never a match. */
export function servedReason(served: Served, round: { tag: string; sha: string }) {
  if ('error' in served) return `staging did not say which commit it serves: ${served.error}`
  if (served.commit === round.sha) return undefined
  const what = served.commit
    ? `commit ${short(served.commit)}`
    : 'a build that does not name its commit'
  return `staging serves ${what}, not ${round.tag} (${short(round.sha)})`
}

/** Deploys the tag when staging can be deployed, then waits for it to serve the tag's commit. */
export async function stagingPreflight(
  deps: PreflightDeps,
  round: { tag: string; sha: string },
): Promise<string | undefined> {
  if (deps.deploy) {
    try {
      await deps.deploy(round.tag)
    } catch (error) {
      return `staging could not be deployed to ${round.tag}: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = now() + (deps.deploy ? (deps.waitMs ?? HEALTH_WAIT_MS) : 0)
  for (;;) {
    const reason = servedReason(await deps.served(), round)
    if (!reason || now() >= deadline) return reason
    await sleep(2_000)
  }
}

/** Reads `/api/health` of staging, bounded in time. */
export async function readServed(
  url: string,
  fetcher: typeof fetch = fetch,
  limitMs = HEALTH_READ_MS,
): Promise<Served> {
  try {
    const response = await fetcher(new URL('/api/health', url), {
      signal: AbortSignal.timeout(limitMs),
    })
    if (!response.ok) return { error: `/api/health answered ${response.status}` }
    const body = (await response.json()) as { commit?: unknown }
    return { commit: typeof body.commit === 'string' ? body.commit : null }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** The last lines a failed command printed, enough to say why without the whole build log. */
const tail = (text: string, lines = 5) => text.trim().split('\n').slice(-lines).join('\n')

/**
 * `scripts/deploy-staging.sh <tag>` of this checkout, when `FACTORY_DOGFOOD_STAGING_DIR` names the staging
 * checkout; nothing otherwise, and the round only checks what staging serves.
 */
export function deployFromEnv(
  env: NodeJS.ProcessEnv,
  root = process.cwd(),
): ((tag: string) => Promise<void>) | undefined {
  if (!env.FACTORY_DOGFOOD_STAGING_DIR?.trim()) return undefined
  return (tag) =>
    new Promise((resolve, reject) => {
      execFile(
        join(root, 'scripts', 'deploy-staging.sh'),
        [tag],
        { env, timeout: DEPLOY_LIMIT_MS, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (!error) return resolve()
          reject(new Error(tail(String(stderr)) || error.message))
        },
      )
    })
}
