import { describe, expect, it, vi } from 'vitest'
import type { Database } from '../db'
import { MEMORY_BRANCH } from './format'
import { KnowledgeRefused, saveKnowledge, type KnowledgeDeps } from './sync'

/** A database with no enabled project, which fails the test if anything writes to it. */
const emptyDb = () => {
  const write = vi.fn(() => {
    throw new Error('the configuration was written')
  })
  const db = {
    select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
    insert: write,
    update: write,
    delete: write,
    execute: write,
  } as unknown as Database
  return { db, write }
}

const deps = (defaultBranch: string) => {
  const { db, write } = emptyDb()
  const api = {
    defaultBranch: vi.fn(async () => defaultBranch),
    branchHead: vi.fn(async () => null),
    openPullRequest: vi.fn(),
    readPullRequest: vi.fn(),
  }
  const d = {
    db,
    github: { installationToken: async () => ({ token: 't' }) },
    api,
    root: '/nowhere',
    author: { name: 'factory', email: 'factory@example.com' },
  } as unknown as KnowledgeDeps
  return { d, api, write }
}

describe('saveKnowledge and the branch of the rules', () => {
  it(`refuses a repository whose default branch is ${MEMORY_BRANCH} when no branch is typed`, async () => {
    const { d, api, write } = deps(MEMORY_BRANCH)
    const saving = saveKnowledge(d, { repository: 'me/kb' })
    await expect(saving).rejects.toThrow(KnowledgeRefused)
    await expect(saving).rejects.toThrow(/branch the factory writes its notes to/)
    expect(api.branchHead).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it(`refuses ${MEMORY_BRANCH} typed as the branch, before asking for the default branch`, async () => {
    const { d, api, write } = deps('main')
    await expect(saveKnowledge(d, { repository: 'me/kb', branch: MEMORY_BRANCH })).rejects.toThrow(
      /branch the factory writes its notes to/,
    )
    expect(api.defaultBranch).not.toHaveBeenCalled()
    expect(api.branchHead).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('goes on to read the head of any other default branch', async () => {
    const { d, api } = deps('main')
    await expect(saveKnowledge(d, { repository: 'me/kb' })).rejects.toThrow(/has no commit yet/)
    expect(api.branchHead).toHaveBeenCalledWith('me/kb', 't', 'main')
  })
})
