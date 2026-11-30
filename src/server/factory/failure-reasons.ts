/**
 * How a failed run starts its reason, for the failures the coordinator acts on (`coordinator/exceptions.ts`).
 * The run writes them and the coordinator recognises them from here, so a change to the wording changes both.
 */

/** The checks did not pass on the last commit and no attempt was left: `no pull request: "lint" failed at abc1234`. */
export const NO_PULL_REQUEST = 'no pull request: '

/**
 * The agent changed nothing because what it needs does not exist yet (a release, an issue, a branch). It is not
 * `NO_CHANGE`, so the coordinator does not send the work back for nothing: a person reads it.
 */
export const BLOCKED_NO_CHANGE =
  'blocked, the agent made no change: what it needs does not exist yet'

/** The agent left the repository as it found it. */
export const NO_CHANGE = 'the agent made no change to the repository'

/**
 * How the handover of approved work that changes the agents' configuration or the quality gates starts its
 * reason (`heldFor`). The work passed its checks and its review, so it is a wait the factory was designed to
 * have, never a failure: the coordinator reads it from here.
 */
export const HELD_FOR_A_PERSON = 'it changes what the factory never integrates on its own'

/**
 * A run that refused to start an agent pass or a step because the sandbox would stop before it ended
 * (`agent-time.ts` writes the rest). The work is on the branch, so the coordinator continues from it.
 */
export const NO_TIME_LEFT = 'no time left for '
