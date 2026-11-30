import type { CodingHarness } from '../factory/harness'
import { mergeEgress } from '../factory/run-support'
import {
  createIsolatedSandbox,
  type EgressRule,
  type IsolatedSandboxProvider,
} from '../factory/sandbox'

import type { AgentRun } from './runner'

/**
 * One agent pass of a dogfooding round (ADR 0015): a sandbox with a headless browser that can reach the staging
 * panel, GitHub and the agent's own provider, and nothing else. The agent is an end user: it gets no clone of
 * any repository and none of the owner's private notes, since what it writes becomes a public issue. The staging
 * session is attached by the firewall, so the agent is signed in and never holds the cookie. No GitHub
 * credential is ever on the firewall: the agent reaches github.com as an anonymous reader.
 */

/** Where the agent works: an empty directory, so nothing of a repository is there to read. */
export const WORK_DIR = '/tmp/dogfood'
const PASS_MS = 45 * 60_000
const LOGIN_MS = 15_000

export type StagingAccess = {
  /** The address of the staging panel, as the sandbox reaches it. */
  url: string
  /** The owner token of the staging panel. It never enters a sandbox, a prompt or a log. */
  token: string
}

export type SessionDeps = {
  sandbox: IsolatedSandboxProvider
  /** The agent that uses the product. */
  harness: () => CodingHarness
  roundId: number
  passMs?: number
  fetch?: typeof fetch
}

/**
 * Signs in to the staging panel as its owner and returns the session cookie (`name=value`). Throws with what
 * the panel answered, never with the token.
 */
export async function stagingCookie(
  access: StagingAccess,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(new URL('/api/panel/login', access.url), {
    method: 'POST',
    // LoopZero refuses a write without this header (its CSRF check), as the panel's own client sends it.
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1' },
    body: JSON.stringify({ token: access.token }),
    signal: AbortSignal.timeout(LOGIN_MS),
  })
  if (!response.ok) {
    throw new Error(`the staging panel answered ${response.status} to the sign-in`)
  }
  const cookie = response.headers.getSetCookie().at(0)?.split(';').at(0)?.trim()
  if (!cookie?.includes('='))
    throw new Error('the staging panel signed in without a session cookie')
  return cookie
}

/** The only destinations a pass reaches: staging signed in, GitHub and npm unsigned, and the agent's provider. */
export function passEgress(stagingUrl: string, cookie: string, agent: EgressRule[]): EgressRule[] {
  return mergeEgress([
    [
      { domain: new URL(stagingUrl).hostname, headers: { cookie } },
      { domain: 'github.com' },
      { domain: 'registry.npmjs.org' },
    ],
    agent,
  ])
}

/** The agent of a round: every pass in a new sandbox, always stopped, with nothing kept from another pass. */
export function agentWith(deps: SessionDeps, access: StagingAccess) {
  return async (prompt: string, label: string): Promise<AgentRun> => {
    const timeoutMs = deps.passMs ?? PASS_MS
    let stop: (() => Promise<void>) | undefined
    try {
      const cookie = await stagingCookie(access, deps.fetch)
      const agent = deps.harness()
      const sandbox = await createIsolatedSandbox(deps.sandbox, {
        owner: { owner: 'dogfood', roundId: deps.roundId, pass: label },
        timeoutMs: timeoutMs + 5 * 60_000,
        egress: passEgress(access.url, cookie, await agent.egress()),
        image: 'browser',
      })
      stop = () => sandbox.stop().catch(() => {})
      await sandbox.backend.execute(`mkdir -p ${WORK_DIR}`)
      await agent.prepare?.(sandbox.backend)
      const result = await agent.run(sandbox.backend, { cwd: WORK_DIR, timeoutMs, prompt })
      if (result.quota) return { ok: false, reason: `the quota ran out: ${result.quota.message}` }
      return result.ok
        ? { ok: true, answer: result.summary }
        : { ok: false, reason: result.summary.slice(0, 600) }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    } finally {
      await stop?.()
    }
  }
}
