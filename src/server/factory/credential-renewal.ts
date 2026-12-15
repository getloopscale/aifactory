import type { EgressRule, IsolatedSandbox } from './sandbox'

/**
 * How often a running sandbox gets a new GitHub token. GitHub's installation tokens last an hour, and
 * `installationToken` hands one out until it has 55 minutes left, so a token the run holds is never older
 * than this plus five minutes. That leaves a call that starts with it more than half an hour to finish.
 */
export const CREDENTIAL_RENEWAL_MS = 15 * 60_000

/** The firewall rule that lets the sandbox's git reach github.com as the factory's installation. */
export function githubEgress(token: string): EgressRule {
  return {
    domain: 'github.com',
    headers: {
      authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    },
  }
}

/**
 * The rules with the GitHub credential taken off: github.com stays on the allowlist, with no header, so the
 * firewall still names every domain and nothing in the sandbox can reach GitHub as the factory.
 */
export const withoutGithubCredential = (egress: EgressRule[]): EgressRule[] =>
  egress.map((rule) => (rule.domain === 'github.com' ? { domain: rule.domain } : rule))

/** Whether these firewall rules let the sandbox reach GitHub as the factory's installation. */
export const attachesGithubCredential = (egress: EgressRule[]): boolean =>
  egress.some((rule) => rule.domain === 'github.com' && Object.keys(rule.headers ?? {}).length > 0)

/**
 * Takes the GitHub credential off the firewall of a sandbox whose clone is done, before any agent starts in it. A
 * sandbox that cannot change its firewall is refused: its agent would run with the credential.
 */
export async function dropGithubCredential(
  sandbox: Pick<IsolatedSandbox, 'updateEgress'>,
  egress: EgressRule[],
): Promise<void> {
  if (!sandbox.updateEgress) {
    throw new Error(
      'this sandbox cannot change its firewall, so its agent would run with the GitHub credential',
    )
  }
  await sandbox.updateEgress(withoutGithubCredential(egress))
}

/** One git step of the factory's own (a fetch, a push), run with the GitHub credential on the firewall. */
export type GithubStep = <T>(step: () => Promise<T>) => Promise<T>

/**
 * Runs `step` on a sandbox whose firewall is given `egress` (its GitHub rule with a token) for it, and the same rules
 * without the credential after, whether the step passed or failed.
 */
export async function withGithubCredential<T>(
  sandbox: Pick<IsolatedSandbox, 'updateEgress'>,
  egress: EgressRule[],
  step: () => Promise<T>,
): Promise<T> {
  if (!sandbox.updateEgress) {
    throw new Error(
      'this sandbox cannot change its firewall, so it cannot take the GitHub credential',
    )
  }
  await sandbox.updateEgress(egress)
  try {
    return await step()
  } finally {
    await sandbox.updateEgress(withoutGithubCredential(egress))
  }
}

/**
 * The GitHub credential of a sandbox, attached only while the factory's own git needs it: its clone, fetch and
 * push. An agent pass and a round of checks run code the factory did not write, so the firewall holds no GitHub
 * credential while they run (GHSA-frpp-5gq6-h37x).
 */
export type GithubGate = {
  /** The rules the firewall is to hold now: `egress`, its GitHub rule bare unless a git step holds it. */
  inForce(): EgressRule[]
  /**
   * Runs `step` with the GitHub rule attached (with `token` when given, else the one `egress` holds) and takes it
   * off after, whether the step passed or failed. A firewall that refuses to take it off fails the step.
   */
  during<T>(step: () => Promise<T>, token?: string): Promise<T>
}

/**
 * The gate over `egress`, whose GitHub rule the renewal keeps current in place. `send` gives the firewall a set
 * of rules, built when it is sent; it is the sandbox's one queue of firewall changes, so a renewal that lands
 * while nothing holds the gate puts the new token in `egress` and never on the firewall.
 */
export function githubGate(
  egress: EgressRule[],
  send: (rules: () => EgressRule[]) => Promise<void>,
): GithubGate {
  let held = 0
  let token: string | undefined
  const inForce = () => {
    if (held === 0) return withoutGithubCredential(egress)
    return token ? withGithubToken(egress, token) : [...egress]
  }
  return {
    inForce,
    async during(step, given) {
      held += 1
      if (given) token = given
      try {
        if (held === 1 || given) await send(inForce)
        return await step()
      } finally {
        held -= 1
        if (held === 0) {
          token = undefined
          await send(inForce)
        }
      }
    },
  }
}

export type CredentialRenewal = {
  /** A new token for the task's repository. */
  mint: () => Promise<string>
  /** The run's own calls to GitHub use the token from here on. */
  onToken: (token: string) => void
  /** A renewal that failed. The run keeps the token it has and the next interval tries again. */
  onFailure?: (error: unknown) => void
}

const CANNOT_RENEW =
  'this sandbox provider cannot renew the credentials of a running sandbox, so a run would outlive its GitHub token'

/** The firewall rules with `token` on github.com and every other rule kept. */
const withGithubToken = (egress: EgressRule[], token: string) =>
  egress.map((rule) => (rule.domain === 'github.com' ? githubEgress(token) : rule))

/**
 * Gives a sandbox that just started a GitHub token minted now, the firewall first, then the run. The wait for a
 * sandbox has no limit (#405) and the token in its firewall was minted before it, so after a long wait that
 * token ends before the first renewal comes, and the clone or the push fails (getloopscale/loopfactory#424).
 */
export async function freshGithubCredential(
  sandbox: IsolatedSandbox,
  egress: EgressRule[],
  renewal: Pick<CredentialRenewal, 'mint' | 'onToken'>,
): Promise<void> {
  if (!sandbox.updateEgress) throw new Error(CANNOT_RENEW)
  let token: string
  try {
    token = await renewal.mint()
  } catch (error) {
    throw new Error(
      `could not mint a GitHub token for the sandbox that just started: ${String(error)}`,
      { cause: error },
    )
  }
  await sandbox.updateEgress(withGithubToken(egress, token))
  renewal.onToken(token)
}

/**
 * Renews the GitHub token of a running sandbox every `CREDENTIAL_RENEWAL_MS`: the firewall first, then the
 * run, so the run never holds a token the sandbox's git does not. This is what lets a run last longer than
 * the hour a token does (getloopscale/loopfactory#4). Stopping the returned sandbox, or saving it to a
 * snapshot, stops the renewals.
 */
export function renewGithubCredential(
  sandbox: IsolatedSandbox,
  egress: EgressRule[],
  renewal: CredentialRenewal,
): IsolatedSandbox {
  const update = sandbox.updateEgress?.bind(sandbox)
  if (!update) {
    throw new Error(CANNOT_RENEW)
  }
  const onFailure =
    renewal.onFailure ??
    ((error: unknown) =>
      console.warn(JSON.stringify({ event: 'credential_renewal_failed', error: String(error) })))
  let renewing = false
  const renew = async () => {
    if (renewing) return
    renewing = true
    try {
      const token = await renewal.mint()
      await update(withGithubToken(egress, token))
      renewal.onToken(token)
    } catch (error) {
      onFailure(error)
    } finally {
      renewing = false
    }
  }
  const timer = setInterval(() => void renew(), CREDENTIAL_RENEWAL_MS)
  timer.unref?.()
  const snapshot = sandbox.snapshot?.bind(sandbox)
  return {
    ...sandbox,
    stop: async () => {
      clearInterval(timer)
      await sandbox.stop()
    },
    // Saving the disk stops the sandbox too, so nothing is left to renew.
    ...(snapshot && {
      snapshot: async () => {
        clearInterval(timer)
        return snapshot()
      },
    }),
  }
}
