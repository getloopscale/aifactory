import { describe, expect, it, vi } from 'vitest'

import { attachesGithubCredential } from '../factory/credential-renewal'
import { FakeSandbox } from '../factory/fake-sandbox'
import type { CodingHarness } from '../factory/harness'
import type { EgressRule, StopOptions } from '../factory/sandbox'

import {
  closeWorkspace,
  liveWorkspace,
  openWorkspace,
  retainWorkspace,
  WorkspaceRefused,
  type WorkspaceDeps,
  type WorkspaceStore,
} from './workspace'

const TOKEN = 'ghs_secret_token_value'
const session = {
  id: 's1',
  repository: 'acme/app',
  baseBranch: 'workspace',
  workBranch: 'code/s1',
  snapshotId: null as string | null,
}

function setup(store: Partial<WorkspaceStore> = {}) {
  const sandbox = new FakeSandbox((command) =>
    command.includes('@@numstat@@')
      ? {
          stdout:
            '@@numstat@@\0' +
            '1\t0\ta.txt\0' +
            '\0\0@@patch@@\0diff --git a/a.txt b/a.txt\n@@ -0,0 +1 @@\n+x\n',
        }
      : command.includes('rev-parse')
        ? { stdout: '/home/work\n' }
        : undefined,
  )
  const installationToken = vi.fn(async (_repo: string) => ({ token: TOKEN }))
  const saveSnapshot = vi.fn(async () => undefined)
  const saveDiff = vi.fn(async (_id: string, _diff: unknown) => undefined)
  const deps: WorkspaceDeps = {
    sandbox,
    harness: { name: 'fake', egress: async () => [{ domain: 'api.example.com' }] } as CodingHarness,
    github: { installationToken },
    store: {
      enabled: async () => true,
      knowledgeRepository: async () => 'acme/knowledge',
      saveSnapshot,
      saveDiff,
      ...store,
    },
  }
  return { sandbox, deps, installationToken, saveSnapshot, saveDiff }
}

/**
 * A provider that frees the snapshot a sandbox was restored from once it stops, as E2B does, unless the stop
 * says to keep it; `existing` is what is left of `snap-9`, the session's snapshot.
 */
function freesOrigin(provider: FakeSandbox, failSnapshot = false) {
  const state = { existing: true }
  const restore = provider.restore.bind(provider)
  provider.restore = async (snapshotId, spec) => {
    const sandbox = await restore(snapshotId, spec)
    const free = (options?: StopOptions) => {
      if (!options?.keepOrigin) state.existing = false
    }
    return {
      ...sandbox,
      stop: async (options) => (await sandbox.stop(options), free(options)),
      snapshot: async () => {
        if (failSnapshot) throw new Error('snapshot refused')
        const id = await sandbox.snapshot!()
        free()
        return id
      },
    }
  }
  return state
}

describe('openWorkspace', () => {
  it('clones the base, creates the work branch and keeps the token in the firewall only', async () => {
    const { sandbox, deps, installationToken } = setup()
    await openWorkspace(deps, session)
    const commands = sandbox.backend.commands
    expect(installationToken).toHaveBeenCalledWith('acme/app')
    expect(commands.some((c) => c.includes('clone'))).toBe(true)
    expect(commands.some((c) => c.includes('checkout') && c.includes("'workspace'"))).toBe(true)
    expect(commands.some((c) => c.includes('checkout -b') && c.includes('code/s1'))).toBe(true)
    const [spec] = sandbox.specs
    expect(spec!.egress.map((r) => r.domain)).toEqual(
      expect.arrayContaining(['github.com', 'api.example.com']),
    )
    expect(spec!.egress.find((r) => r.domain === 'github.com')?.headers).toBeDefined()
    const encoded = Buffer.from(`x-access-token:${TOKEN}`).toString('base64')
    for (const text of [...commands, ...sandbox.backend.files.values()]) {
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(encoded)
    }
  })

  it('restores a snapshot and runs no clone', async () => {
    const { sandbox, deps } = setup()
    await openWorkspace(deps, { ...session, snapshotId: 'snap-9' })
    expect(sandbox.restored).toEqual(['snap-9'])
    expect(sandbox.backend.commands.some((c) => c.includes('clone'))).toBe(false)
  })

  it('takes the GitHub credential off the firewall after the clone, before the agent is prepared', async () => {
    const { sandbox, deps } = setup()
    let atPrepare: EgressRule[] | undefined
    deps.harness = {
      ...deps.harness,
      prepare: async () => {
        atPrepare = sandbox.inForce
      },
    } as CodingHarness
    await openWorkspace(deps, session)
    const clone = sandbox.ran.filter(({ command }) => command.includes('clone'))
    expect(clone.length).toBeGreaterThan(0)
    for (const step of clone) expect(attachesGithubCredential(step.egress)).toBe(true)
    expect(atPrepare).toEqual([
      { domain: 'github.com' },
      { domain: 'api.example.com' },
      { domain: 'registry.npmjs.org' },
    ])
    expect(attachesGithubCredential(sandbox.inForce)).toBe(false)
  })

  it('restores a snapshot, and reconnects to a sandbox, with no GitHub credential at all', async () => {
    const restoring = setup()
    await openWorkspace(restoring.deps, { ...session, snapshotId: 'snap-9' })
    expect(attachesGithubCredential(restoring.sandbox.specs[0]!.egress)).toBe(false)
    expect(restoring.sandbox.egressUpdates.some(attachesGithubCredential)).toBe(false)

    const reconnecting = setup()
    reconnecting.sandbox.up.set('sbx-7', { id: 'sbx-7', startedAt: new Date(), metadata: {} })
    reconnecting.sandbox.inForce = [
      { domain: 'github.com', headers: { authorization: 'Basic old' } },
    ]
    await openWorkspace(reconnecting.deps, { ...session, snapshotId: null, sandboxId: 'sbx-7' })
    expect(reconnecting.sandbox.reconnected).toEqual(['sbx-7'])
    expect(attachesGithubCredential(reconnecting.sandbox.inForce)).toBe(false)
  })

  it.each([
    ['disabled', { enabled: async () => false }, 'acme/app'],
    ['the knowledge repository', { knowledgeRepository: async () => 'ACME/app' }, 'acme/app'],
  ])('refuses %s and creates no sandbox', async (_name, store, name) => {
    const { sandbox, deps, installationToken } = setup(store)
    const error = await openWorkspace(deps, session).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WorkspaceRefused)
    expect((error as WorkspaceRefused).repository).toBe(name)
    expect(sandbox.specs).toEqual([])
    expect(installationToken).not.toHaveBeenCalled()
  })

  it('refuses a branch that would read as a flag', async () => {
    const { sandbox, deps } = setup()
    await expect(openWorkspace(deps, { ...session, workBranch: '-x' })).rejects.toBeInstanceOf(
      WorkspaceRefused,
    )
    expect(sandbox.specs).toEqual([])
  })

  it('stops the sandbox when the checkout fails', async () => {
    const { sandbox, deps } = setup()
    sandbox.backend.commands.length = 0
    const failing = new FakeSandbox((c) =>
      c.includes('checkout -b') ? { exitCode: 1 } : undefined,
    )
    await expect(openWorkspace({ ...deps, sandbox: failing }, session)).rejects.toThrow()
    expect(failing.stopped).toBe(1)
  })

  it('keeps the snapshot it restored from when the opening fails', async () => {
    const { deps } = setup()
    const failing = new FakeSandbox((c) => (c.includes('rev-parse') ? { exitCode: 1 } : undefined))
    const origin = freesOrigin(failing)
    await expect(
      openWorkspace({ ...deps, sandbox: failing }, { ...session, snapshotId: 'snap-9' }),
    ).rejects.toThrow()
    expect(failing.stopped).toBe(1)
    expect(origin.existing).toBe(true)
  })
})

describe('closeWorkspace', () => {
  it('stores the snapshot id and stops the sandbox', async () => {
    const { sandbox, deps, saveSnapshot } = setup()
    const workspace = await openWorkspace(deps, session)
    const id = await closeWorkspace(deps, session, workspace)
    expect(id).toBe('snap-1')
    expect(saveSnapshot).toHaveBeenCalledWith('s1', 'snap-1')
    expect(sandbox.stopped).toBe(1)
  })

  it('keeps the diff before the snapshot, and the open workspace is read until then', async () => {
    const { deps, saveDiff, saveSnapshot } = setup()
    const workspace = await openWorkspace(deps, session)
    expect(liveWorkspace('s1')?.workspace).toBe(workspace)
    await closeWorkspace(deps, session, workspace)
    expect(saveDiff).toHaveBeenCalledWith('s1', {
      files: [expect.objectContaining({ path: 'a.txt', added: 1, removed: 0 })],
    })
    expect(saveDiff.mock.invocationCallOrder[0]!).toBeLessThan(
      saveSnapshot.mock.invocationCallOrder[0]!,
    )
    expect(liveWorkspace('s1')).toBeUndefined()
  })

  it('still saves the workspace when the diff cannot be read or kept', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { deps, saveSnapshot } = setup({
      saveDiff: async () => {
        throw new Error('db down')
      },
    })
    const workspace = await openWorkspace(deps, session)
    await expect(closeWorkspace(deps, session, workspace)).resolves.toBe('snap-1')
    expect(saveSnapshot).toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the diff was not kept'))
    warn.mockRestore()
  })

  it('stops the sandbox and throws when the snapshot cannot be kept', async () => {
    const { sandbox, deps } = setup({
      saveSnapshot: async () => {
        throw new Error('db down')
      },
    })
    const workspace = await openWorkspace(deps, session)
    await expect(closeWorkspace(deps, session, workspace)).rejects.toThrow('db down')
    expect(sandbox.stopped).toBe(1)
  })

  it('keeps the snapshot it restored from when the new snapshot fails', async () => {
    const { sandbox, deps, saveSnapshot } = setup()
    const origin = freesOrigin(sandbox, true)
    const restored = { ...session, snapshotId: 'snap-9' }
    const workspace = await openWorkspace(deps, restored)
    await expect(closeWorkspace(deps, restored, workspace)).rejects.toThrow('snapshot refused')
    expect(sandbox.stopped).toBe(1)
    expect(saveSnapshot).not.toHaveBeenCalled()
    expect(origin.existing).toBe(true)
  })

  it('frees the snapshot it restored from once the new one is saved', async () => {
    const { sandbox, deps } = setup()
    const origin = freesOrigin(sandbox)
    const restored = { ...session, snapshotId: 'snap-9' }
    const workspace = await openWorkspace(deps, restored)
    await expect(closeWorkspace(deps, restored, workspace)).resolves.toBe('snap-1')
    expect(origin.existing).toBe(false)
  })
})

describe('retainWorkspace', () => {
  it('keeps the diff and forgets the open workspace', async () => {
    const saveSandbox = vi.fn(async () => undefined)
    const { deps, saveDiff } = setup({ saveSandbox })
    const workspace = await openWorkspace(deps, session)
    await retainWorkspace(deps, session, workspace)
    expect(saveDiff).toHaveBeenCalledWith('s1', {
      files: [expect.objectContaining({ path: 'a.txt' })],
    })
    expect(liveWorkspace('s1')).toBeUndefined()
  })

  it('closes the workspace with a snapshot when its id cannot be kept', async () => {
    // The first save is the open's own; the one of the retention fails.
    const saveSandbox = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('db down'))
    const { sandbox, deps, saveSnapshot } = setup({ saveSandbox })
    const workspace = await openWorkspace(deps, session)
    await retainWorkspace(deps, session, workspace)
    expect(saveSnapshot).toHaveBeenCalledWith('s1', 'snap-1')
    expect(sandbox.stopped).toBe(1)
    expect(liveWorkspace('s1')).toBeUndefined()
  })
})
