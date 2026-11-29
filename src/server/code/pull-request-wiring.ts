import type { CodeSession } from '../../shared/code'
import { getDb } from '../db'
import { integrationBranch } from '../factory/branches'
import { factoryDeps } from '../factory/deps'
import { harnessRegistry } from '../factory/harness-registry'
import { loadRepoConfig } from '../factory/repo-config'
import { effectiveEnv } from '../factory/settings'
import { createGithubApi } from '../github/pulls'

import { PullRequestRefused, type PullRequestDeps } from './pull-request'
import { codeCapReached, codeMaxSandboxes, underCapLock } from './slots'
import { getSession, savePullRequest, withPullRequestLock } from './store'
import {
  closeWorkspace,
  openWorkspace,
  refuseUnlessAllowed,
  workspaceStore,
  WorkspaceCapped,
  WorkspaceRefused,
  type Workspace,
  type WorkspaceDeps,
} from './workspace'
import { readableWorkspace, type ReadableWorkspace } from './workspace-read'

type Lease = Awaited<ReturnType<PullRequestDeps['workspace']>>

/** How a pull request gets at a session's checkout. */
export type WorkspaceAccess = {
  /** Throws `WorkspaceRefused` unless the factory may still write to the session's repository. */
  allowed(session: CodeSession): Promise<void>
  /** The running sandbox of the session, from this process or through the provider's reconnect. */
  reach(session: CodeSession): Promise<ReadableWorkspace | undefined>
  /**
   * A workspace restored from the session's snapshot for the call, and closed again after it. Throws
   * `WorkspaceCapped` when the code workspaces up fill the cap.
   */
  restore(session: CodeSession): Promise<{ workspace: Workspace; release(): Promise<void> }>
}

/**
 * The checkout a pull request is made from. An idle session's sandbox is up, whichever process ran its turn, so it
 * is reached and left up: the page keeps saying it is ready and its files stay readable. One that cannot be reached
 * is refused, never restored from a snapshot that may be older than its files. A stopped or failed session has no
 * sandbox, so one is restored for the call and saved again after it, keeping the commit in the snapshot.
 */
export async function sessionWorkspace(
  access: WorkspaceAccess,
  session: CodeSession,
): Promise<Lease> {
  try {
    // Asked before any sandbox is reached: a repository disabled since the session started gets no push.
    await access.allowed(session)
    if (session.state !== 'idle') return await access.restore(session)
  } catch (error) {
    throw refusal(error)
  }
  const reached = await access.reach(session)
  if (!reached) {
    throw new PullRequestRefused(
      409,
      'The workspace of the session cannot be reached. Try again in a moment, or send a message to start it.',
    )
  }
  return {
    workspace: { backend: reached.backend, repoDir: reached.repoDir },
    release: async () => undefined,
  }
}

/** A refusal of the workspace as the refusal of the pull request; any other error as it is. */
function refusal(error: unknown): unknown {
  if (error instanceof WorkspaceRefused) {
    return new PullRequestRefused(409, `The factory may not write to ${error.message}.`)
  }
  if (error instanceof WorkspaceCapped) {
    return new PullRequestRefused(
      409,
      'Code Mode already has as many workspaces up as it may. Try again once another session is put away.',
    )
  }
  return error
}

/**
 * Restores a session's workspace as a turn opens one: the count of code sandboxes and the start are one step under
 * the cap's lock, and a new sandbox past the cap throws `WorkspaceCapped`.
 */
export async function restoreUnderCap(
  deps: WorkspaceDeps,
  session: CodeSession,
  cap: { limit: number; lock<T>(work: () => Promise<T>): Promise<T> },
): Promise<Workspace> {
  return cap.lock(() =>
    openWorkspace(
      { ...deps, mayStart: async () => !(await codeCapReached(deps.sandbox, cap.limit)) },
      session,
    ),
  )
}

/** The real dependencies of `openSessionPullRequest`. */
export async function pullRequestDeps(): Promise<PullRequestDeps> {
  const env = await effectiveEnv(getDb())
  const run = factoryDeps(env)
  const registry = harnessRegistry(env)
  const store = workspaceStore(getDb())
  const github = createGithubApi()
  const cap = {
    limit: codeMaxSandboxes(env),
    lock: <T>(work: () => Promise<T>) => underCapLock(getDb(), work),
  }
  const access: WorkspaceAccess = {
    allowed: (session) => refuseUnlessAllowed({ store }, session),
    reach: (session) => readableWorkspace(session, async () => run.sandbox),
    async restore(session) {
      const build = registry[session.harness]
      if (!build) throw new Error(`unknown agent "${session.harness}"`)
      const harness = build(session.model ? { model: session.model } : undefined)
      const deps: WorkspaceDeps = {
        sandbox: run.sandbox,
        harness,
        github: {
          installationToken: (repository: string) => run.github.installationToken(repository),
        },
        knowledge: run.knowledge,
        store,
      }
      const workspace = await restoreUnderCap(deps, session, cap)
      return {
        workspace,
        release: async () => void (await closeWorkspace(deps, session, workspace)),
      }
    },
  }
  return {
    github,
    installationToken: (repository) => run.github.installationToken(repository),
    integrationBranchOf: async (repository) =>
      integrationBranch(await loadRepoConfig(getDb(), repository)),
    workspace: (session) => sessionWorkspace(access, session),
    session: getSession,
    lock: withPullRequestLock,
    savePullRequest,
    author: run.author,
  }
}
