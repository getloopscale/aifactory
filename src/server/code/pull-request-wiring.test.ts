import { describe, expect, it, vi } from 'vitest'

import type { CodeSession, CodeState } from '../../shared/code'
import { attachesGithubCredential, githubEgress } from '../factory/credential-renewal'
import { FakeSandbox, type Reply } from '../factory/fake-sandbox'
import type { CodingHarness } from '../factory/harness'
import type { SandboxSpec } from '../factory/sandbox'

import { openSessionPullRequest, PullRequestRefused, type PullRequestDeps } from './pull-request'
import {
  restoreUnderCap,
  sessionCredential,
  sessionWorkspace,
  type WorkspaceAccess,
} from './pull-request-wiring'
import {
  refuseUnlessAllowed,
  WorkspaceCapped,
  type Workspace,
  type WorkspaceDeps,
  type WorkspaceStore,
} from './workspace'
import { readableWorkspace } from './workspace-read'

const session = (state: CodeState = 'idle', sandboxId: string | null = 'sbx-1'): CodeSession =>
  ({
    id: 's1',
    repository: 'acme/app',
    baseBranch: 'workspace',
    workBranch: 'code/s1',
    harness: 'codex',
    state,
    sandboxId,
  }) as CodeSession

/** A sandbox that is up in another process: this one has no live workspace and reaches it by reconnecting. */
function elsewhere(enabled = true) {
  const sandbox = new FakeSandbox((command): Reply | undefined => {
    if (command.includes('--show-toplevel')) return { stdout: '/home/work\n' }
    if (command.includes(' diff --name-only')) return { stdout: 'a.txt\0' }
    if (command.includes(' merge-base')) return { stdout: 'abc123\n' }
    if (command.includes(' status --porcelain')) return { stdout: ' M a.txt\n' }
    return undefined
  })
  sandbox.up.set('sbx-1', { id: 'sbx-1', startedAt: new Date(), metadata: {} })
  const restore = vi.fn<WorkspaceAccess['restore']>()
  const store = { enabled: async () => enabled, knowledgeRepository: async () => undefined }
  const access: WorkspaceAccess = {
    allowed: (s) => refuseUnlessAllowed({ store: store as unknown as WorkspaceStore }, s),
    reach: (s) => readableWorkspace(s, async () => sandbox),
    restore,
    credential: (s, given) =>
      sessionCredential(
        {
          provider: sandbox,
          egress: async (token) => [githubEgress(token), { domain: 'api.example.com' }],
          mint: async () => ({ token: 'ghs_push' }),
        },
        s,
        given,
      ),
  }
  return { sandbox, access, restore }
}

function deps(access: WorkspaceAccess, state: () => CodeSession): PullRequestDeps {
  let pulls = 0
  return {
    github: {
      openPullRequest: vi.fn(async () => {
        pulls = 1
        return {
          number: 70,
          url: 'https://github.com/acme/app/pull/70',
          draft: true,
          baseRef: 'workspace',
          headRepo: 'acme/app',
        }
      }),
      openPullRequestsBetween: vi.fn(async () =>
        pulls ? [{ number: 70 }] : [],
      ) as unknown as PullRequestDeps['github']['openPullRequestsBetween'],
    },
    session: async () => state(),
    lock: async (_id, work) => ({ held: true, value: await work() }),
    installationToken: async () => ({ token: 't' }),
    integrationBranchOf: async () => 'workspace',
    workspace: (s) => sessionWorkspace(access, s),
    savePullRequest: async () => undefined,
    author: { name: 'bot', email: 'bot@example.com' },
    pushRetryDelayMs: 0,
  }
}

const pushes = (sandbox: FakeSandbox) => sandbox.backend.commands.filter((c) => / push /.test(c))

describe('the workspace of a pull request', () => {
  it('opens a pull request and then sends new changes through the running sandbox of an idle session, leaving it up', async () => {
    const { sandbox, access, restore } = elsewhere()
    const d = deps(access, () => session())
    const input = { title: 'Add a', body: 'Why' }

    expect(await openSessionPullRequest(d, session(), input)).toMatchObject({ number: 70 })
    expect(pushes(sandbox)).toHaveLength(1)
    // The files route reads the same sandbox afterwards: it is still up, unsaved and unstopped.
    expect(await readableWorkspace(session(), async () => sandbox)).toMatchObject({
      repoDir: '/home/work',
    })

    // Sending the new changes to the pull request the session has.
    expect(await openSessionPullRequest(d, session(), input)).toMatchObject({ number: 70 })
    expect(pushes(sandbox)).toHaveLength(2)
    expect(sandbox.up.has('sbx-1')).toBe(true)
    expect(await readableWorkspace(session(), async () => sandbox)).toBeDefined()

    expect([sandbox.stopped, sandbox.snapshots.length, sandbox.specs.length]).toEqual([0, 0, 0])
    expect(sandbox.restored).toEqual([])
    expect(restore).not.toHaveBeenCalled()
  })

  it("pushes through the session's sandbox with the credential on, and leaves it with none", async () => {
    const { sandbox, access } = elsewhere()
    await openSessionPullRequest(
      deps(access, () => session()),
      session(),
      { title: 'a', body: '' },
    )

    const at = (pattern: RegExp) =>
      sandbox.ran.filter(({ command }) => pattern.test(command)).map((step) => step.egress)
    for (const rules of [...at(/ fetch /), ...at(/ push /)]) {
      expect(rules).toContainEqual(githubEgress('ghs_push'))
    }
    expect(at(/ push /)).toHaveLength(1)
    // Every other command, git or not, runs with the credential off: the merge base, the diff, the commit.
    const others = sandbox.ran.filter(({ command }) => !/ (fetch|push) /.test(command))
    expect(others.some(({ command }) => / (merge-base|commit) /.test(command))).toBe(true)
    for (const { egress } of others) expect(attachesGithubCredential(egress)).toBe(false)
    expect(sandbox.inForce).toEqual([{ domain: 'github.com' }, { domain: 'api.example.com' }])
  })

  it.each([
    ['whose sandbox is not running', 'sbx-gone'],
    ['with no sandbox recorded', null],
  ])('refuses an idle session %s, restoring and stopping nothing', async (_, sandboxId) => {
    const { sandbox, access, restore } = elsewhere()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const s = session('idle', sandboxId)
    const error = await openSessionPullRequest(
      deps(access, () => s),
      s,
      {
        title: 't',
        body: '',
      },
    ).catch((e: unknown) => e)
    warn.mockRestore()
    expect(error).toBeInstanceOf(PullRequestRefused)
    expect((error as PullRequestRefused).status).toBe(409)
    expect(pushes(sandbox)).toEqual([])
    expect(restore).not.toHaveBeenCalled()
    expect([sandbox.stopped, sandbox.snapshots.length, sandbox.restored.length]).toEqual([0, 0, 0])
  })

  it.each(['stopped', 'failed'] as const)(
    'restores the workspace of a %s session for the call and puts it away after it',
    async (state) => {
      const { sandbox, access, restore } = elsewhere()
      const release = vi.fn(async () => undefined)
      const restored = await sandbox.create({ timeoutMs: 1, egress: [{ domain: 'github.com' }] })
      restore.mockResolvedValue({
        workspace: {
          backend: sandbox.backend,
          repoDir: '/home/work',
          sandbox: restored,
        } as unknown as Workspace,
        release,
      })
      const s = session(state, null)
      await openSessionPullRequest(
        deps(access, () => s),
        s,
        { title: 't', body: '' },
      )
      expect(restore).toHaveBeenCalledWith(s)
      expect(release).toHaveBeenCalledOnce()
      expect(sandbox.reconnected).toEqual([])
      // The push went with the credential on the restored sandbox, which ends with none.
      const pushed = sandbox.ran.find(({ command }) => / push /.test(command))
      expect(pushed?.egress).toContainEqual(githubEgress('ghs_push'))
      expect(attachesGithubCredential(sandbox.inForce)).toBe(false)
    },
  )
})

describe('a pull request the factory may not make', () => {
  it.each([
    ['idle', 'sbx-1'],
    ['stopped', null],
  ] as const)(
    'refuses a %s session whose repository was disabled, reaching no sandbox and pushing nothing',
    async (state, sandboxId) => {
      const { sandbox, access, restore } = elsewhere(false)
      const s = session(state, sandboxId)
      const error = await openSessionPullRequest(
        deps(access, () => s),
        s,
        { title: 't', body: '' },
      ).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(PullRequestRefused)
      expect((error as PullRequestRefused).status).toBe(409)
      expect((error as Error).message).toContain('the repository is not enabled')
      expect(pushes(sandbox)).toEqual([])
      expect(sandbox.backend.commands).toEqual([])
      expect(sandbox.reconnected).toEqual([])
      expect(restore).not.toHaveBeenCalled()
    },
  )

  it('refuses a stopped session when the code workspaces up fill the cap', async () => {
    const { sandbox, access, restore } = elsewhere()
    restore.mockRejectedValue(new WorkspaceCapped())
    const s = session('stopped', null)
    const error = await openSessionPullRequest(
      deps(access, () => s),
      s,
      { title: 't', body: '' },
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PullRequestRefused)
    expect((error as PullRequestRefused).status).toBe(409)
    expect(pushes(sandbox)).toEqual([])
  })
})

describe('restoreUnderCap', () => {
  const spec = {
    owner: { owner: 'code', sessionId: 'other' },
    egress: [],
  } as unknown as SandboxSpec

  function restoring(up: number) {
    const sandbox = new FakeSandbox((command) =>
      command.includes('rev-parse') ? { stdout: '/home/work\n' } : undefined,
    )
    const workspaceDeps: WorkspaceDeps = {
      sandbox,
      harness: { name: 'fake', egress: async () => [] } as unknown as CodingHarness,
      github: { installationToken: async () => ({ token: 't' }) },
      store: {
        enabled: async () => true,
        knowledgeRepository: async () => undefined,
        saveSnapshot: async () => undefined,
        saveSandbox: async () => undefined,
        saveDiff: async () => undefined,
      },
    }
    const held: boolean[] = []
    let inside = false
    const cap = {
      limit: 2,
      lock: async <T>(work: () => Promise<T>) => {
        inside = true
        try {
          return await work()
        } finally {
          inside = false
        }
      },
    }
    const counted = sandbox.listSandboxes.bind(sandbox)
    sandbox.listSandboxes = async () => {
      held.push(inside)
      return counted()
    }
    return {
      sandbox,
      workspaceDeps,
      cap,
      held,
      up: () => Promise.all(Array.from({ length: up }, () => sandbox.create(spec))),
    }
  }

  const stopped = { ...session('stopped', null), snapshotId: 'snap-7' } as CodeSession

  it('starts no sandbox past the cap, counting under the lock', async () => {
    const r = restoring(2)
    await r.up()
    await expect(restoreUnderCap(r.workspaceDeps, stopped, r.cap)).rejects.toBeInstanceOf(
      WorkspaceCapped,
    )
    expect(r.sandbox.restored).toEqual([])
    expect(r.held).toEqual([true])
  })

  it('restores the snapshot when a slot is free', async () => {
    const r = restoring(1)
    await r.up()
    const workspace = await restoreUnderCap(r.workspaceDeps, stopped, r.cap)
    expect(workspace.repoDir).toBe('/home/work')
    expect(r.sandbox.restored).toEqual(['snap-7'])
    expect(r.held).toEqual([true])
    workspace.feed.stop()
  })
})
