import {
  provisionRepo,
  RepoProvisionError,
  shellEscapePosix,
  type ProvisionRepoOptions,
  type SandboxBackend,
} from '@getloopscale/loopzero-agents/sandbox'

import type { GithubStep } from './credential-renewal'

/** A clone of these repositories takes seconds; one that takes minutes has stalled. */
export const CLONE_TIMEOUT_MS = 3 * 60_000
export const CLONE_ATTEMPTS = 3

/**
 * `provisionRepo` with a timeout of its own and another try after a failed clone. The SDK's provisioner
 * runs every command with the backend's default timeout (ten minutes here, which agent commands need)
 * and never tries again, so a clone that stalls holds the sandbox for ten minutes and fails the task
 * (usetheokit/theokit-sdk#884). A failure after the clone (the branch is missing) is not retried.
 */
export async function cloneRepository(
  backend: SandboxBackend,
  options: ProvisionRepoOptions,
  online: GithubStep = (step) => step(),
): Promise<{ repoDir: string }> {
  const bounded = onlineForClone(withTimeout(backend, CLONE_TIMEOUT_MS), online)
  for (let attempt = 1; ; attempt++) {
    try {
      return await provisionRepo(bounded, options)
    } catch (error) {
      if (attempt === CLONE_ATTEMPTS || !failedToClone(error)) throw error
      await bounded.execute(`rm -rf -- ${shellEscapePosix(options.instanceId)}`)
    }
  }
}

function failedToClone(error: unknown): boolean {
  return error instanceof RepoProvisionError && error.message.includes('clone failed')
}

/** The same backend, with `timeoutMs` as the default for every command it runs. */
export function withTimeout(backend: SandboxBackend, timeoutMs: number): SandboxBackend {
  return new Proxy(backend, {
    get(target, property) {
      if (property === 'execute') {
        return (command: string, opts: { timeoutMs?: number } = {}) =>
          target.execute(command, { timeoutMs, ...opts })
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** The provisioner's clone: `git` with its options, then `clone`. Nothing else it runs reaches GitHub. */
const CLONE = /^git(?: -c \S+)* clone /

/**
 * The same backend, with `online` around the provisioner's `git clone` alone: the GitHub credential is on the
 * firewall for the clone, and off for what the provisioner runs around it (`rev-parse`, the checkout of the ref,
 * the cleanup before another try).
 */
export function onlineForClone(backend: SandboxBackend, online: GithubStep): SandboxBackend {
  return new Proxy(backend, {
    get(target, property) {
      if (property === 'execute') {
        return (command: string, opts?: { timeoutMs?: number }) =>
          CLONE.test(command)
            ? online(() => target.execute(command, opts))
            : target.execute(command, opts)
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
