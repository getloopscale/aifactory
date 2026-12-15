import { NO_TIME_LEFT } from './failure-reasons'

/** The least an agent pass is worth starting with. Under it, the pass would be cut before it got anywhere. */
export const MIN_AGENT_MS = 5 * 60_000

/**
 * How long one check may take when the deps do not say. loopzero-sdk's tests take 8 to 10 minutes on a busy
 * machine and were cut at 10 three times on 2026-11-11 (getloopscale/loopfactory#24).
 */
export const DEFAULT_CHECK_MS = 15 * 60_000
/** How long a review may take when the deps do not say. */
export const DEFAULT_REVIEW_MS = 10 * 60_000

type Limits = { sandboxMs: number; agentMs: number; checkMs?: number; reviewMs?: number }

/** How the reason of a run stopped by `NoTimeForAgent` starts. */
export const NO_TIME_FOR_AGENT = `${NO_TIME_LEFT}another agent pass: `

/** A run whose sandbox has too little time left for another agent pass and the checks and review after it. */
export class NoTimeForAgent extends Error {
  constructor(elapsedMs: number, sandboxMs: number) {
    super(
      `${NO_TIME_FOR_AGENT}${Math.floor(elapsedMs / 60_000)} of the sandbox's ` +
        `${Math.floor(sandboxMs / 60_000)} minutes are gone, and the checks and the review need the rest`,
    )
    this.name = 'NoTimeForAgent'
  }
}

/**
 * How long the next agent pass may take, `elapsedMs` after the sandbox started: the agent limit, cut so one
 * more round of checks and review still fits before the sandbox stops. A first build that needs most of the
 * limit gets it, and a rework after a long build gets what is left instead of being stopped with the
 * sandbox, which would throw away the work.
 */
export function agentTimeLeft(limits: Limits, elapsedMs: number): number {
  const kept = (limits.checkMs ?? DEFAULT_CHECK_MS) + (limits.reviewMs ?? DEFAULT_REVIEW_MS)
  const left = Math.min(limits.agentMs, limits.sandboxMs - elapsedMs - kept)
  if (left < MIN_AGENT_MS) throw new NoTimeForAgent(elapsedMs, limits.sandboxMs)
  return left
}

/**
 * The limits cut to what the sandbox provider allows: a plan whose sandboxes live an hour (E2B's free one)
 * gets a run planned for an hour, not one stopped halfway through its checks.
 */
export function fitToSession<T extends { sandboxMs: number }>(limits: T, maxSessionMs?: number): T {
  return maxSessionMs !== undefined && maxSessionMs < limits.sandboxMs
    ? { ...limits, sandboxMs: maxSessionMs }
    : limits
}

/** What the next agent pass gets: a time limit, or a new session first because this one is too far gone. */
export type AgentPlan = { kind: 'pass'; timeoutMs: number } | { kind: 'renew' }

/** A provider whose sandboxes live at most `maxSessionMs`, and whether a run can move its disk to a new one. */
export type SessionCap = { maxSessionMs: number; renewable: boolean }

/**
 * How long the next agent pass may take, on two clocks: the run's own limits since it started, and the
 * provider's session cap since the current sandbox started. When the session has no room left but a new one
 * would, and the provider can save the disk, the plan is to renew: E2B's free hour stopped tasks that still
 * had most of their budget after one review asked for changes (getloopscale/loopfactory#29). The run's
 * budget is never extended by a renewal.
 */
export function planAgentPass(
  limits: Limits,
  clock: { runElapsedMs: number; sessionElapsedMs: number },
  session?: SessionCap,
): AgentPlan {
  const overall = agentTimeLeft(limits, clock.runElapsedMs)
  if (session === undefined) {
    return { kind: 'pass', timeoutMs: overall }
  }
  const inSession = { ...limits, sandboxMs: session.maxSessionMs }
  try {
    return {
      kind: 'pass',
      timeoutMs: Math.min(overall, agentTimeLeft(inSession, clock.sessionElapsedMs)),
    }
  } catch (error) {
    if (!session.renewable) throw error
    // A new session that could not hold a pass either would only renew again.
    agentTimeLeft(inSession, 0)
    return { kind: 'renew' }
  }
}

/** A step that may take longer than the sandbox has left: it is not started, so the sandbox never stops under it. */
export class NoTimeForStep extends Error {
  constructor(step: string, neededMs: number, elapsedMs: number, sandboxMs: number) {
    super(
      `${NO_TIME_LEFT}${step}: ${Math.floor(elapsedMs / 60_000)} of the sandbox's ` +
        `${Math.floor(sandboxMs / 60_000)} minutes are gone, and it may take ${Math.ceil(neededMs / 60_000)}`,
    )
    this.name = 'NoTimeForStep'
  }
}

/**
 * Whether a step that may take `neededMs` (the checks, a review) starts now or after a new session, on the two
 * clocks `planAgentPass` reads. Throws `NoTimeForStep` when the run has less than that left, or the session has
 * and no new one would help: a step that started anyway would die with the sandbox, and a provider's own words
 * for that are never read as a run out of time (#873).
 */
export function planStep(
  step: string,
  neededMs: number,
  limits: { sandboxMs: number },
  clock: { runElapsedMs: number; sessionElapsedMs: number },
  session?: SessionCap,
): 'start' | 'renew' {
  if (limits.sandboxMs - clock.runElapsedMs < neededMs) {
    throw new NoTimeForStep(step, neededMs, clock.runElapsedMs, limits.sandboxMs)
  }
  if (session === undefined || session.maxSessionMs - clock.sessionElapsedMs >= neededMs) {
    return 'start'
  }
  if (!session.renewable || session.maxSessionMs < neededMs) {
    throw new NoTimeForStep(step, neededMs, clock.sessionElapsedMs, session.maxSessionMs)
  }
  return 'renew'
}
