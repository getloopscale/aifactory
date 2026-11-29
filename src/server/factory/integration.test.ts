import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Database } from '../db'
import { FakeGithub } from '../../test/fake-github'

import { integrate, type ApprovedWork } from './integration'

vi.mock('./promotion-merge', async (original) => ({
  ...(await original<object>()),
  integrationHeldUntil: async () => undefined,
}))

const OWN = 'getloopscale/aifactory'
const SHA = 'abc1234'
let api: FakeGithub

const work = (repository: string): ApprovedWork => ({
  db: { update: () => ({ set: () => ({ where: async () => {} }) }) } as unknown as Database,
  api,
  taskId: 1,
  repository,
  token: 't',
  branch: 'factory/95',
  integration: 'workspace',
  title: 'Fix (#95)',
})

const open = (repository: string) => {
  api.repo(repository).prepare()
  return api.repo(repository).pullRequest({
    number: 5,
    headRef: 'factory/95',
    baseRef: 'workspace',
    headSha: SHA,
    mergeableState: 'blocked',
  })
}

beforeEach(() => {
  api = new FakeGithub()
})

describe('integrate on the factory repository', () => {
  it('merges nothing and enables no auto-merge when the CI check is not required', async () => {
    const pr = open(OWN)

    const result = await integrate(work(OWN), SHA, pr)

    expect(result).toMatchObject({ error: expect.stringContaining('`check`') })
    expect(api.callsTo('mergePullRequest')).toEqual([])
    expect(api.callsTo('enableAutoMerge')).toEqual([])
  })

  it('refuses when only an unrelated CI status is required', async () => {
    const pr = open(OWN)
    api.repo(OWN).required.set('workspace', ['CI'])

    expect(await integrate(work(OWN), SHA, pr)).toHaveProperty('error')
    expect(api.callsTo('mergePullRequest')).toEqual([])
  })

  it('waits for the check once it is required', async () => {
    const pr = open(OWN)
    api.repo(OWN).required.set('workspace', ['check'])

    expect(await integrate(work(OWN), SHA, pr)).toEqual({ awaitingChecks: ['check'] })
    expect(api.callsTo('mergePullRequest')).toEqual([])
  })
})

describe('integrate on another repository', () => {
  it('merges with no required checks, as before', async () => {
    const pr = open('paulo/app')

    await integrate(work('paulo/app'), SHA, pr)

    expect(api.callsTo('mergePullRequest')).toHaveLength(1)
  })
})

describe('integrate a pull request that is not the expected one', () => {
  const REPO = 'paulo/app'
  const untouched = () => {
    expect(api.callsTo('markReadyForReview')).toEqual([])
    expect(api.callsTo('enableAutoMerge')).toEqual([])
    expect(api.callsTo('mergePullRequest')).toEqual([])
  }

  it('refuses one into another base, and touches nothing', async () => {
    const pr = { ...open(REPO), baseRef: 'main', draft: true, title: '[needs a person] Fix' }

    expect(await integrate(work(REPO), SHA, pr)).toEqual({
      error: 'pull request #5 goes into main, not into workspace',
    })
    untouched()
  })

  it('refuses one from a fork, or from a fork that was deleted', async () => {
    const pr = open(REPO)

    expect(await integrate(work(REPO), SHA, { ...pr, headRepo: 'stranger/app' })).toEqual({
      error: 'pull request #5 comes from stranger/app, not from paulo/app',
    })
    expect(await integrate(work(REPO), SHA, { ...pr, headRepo: undefined })).toEqual({
      error: 'pull request #5 comes from a repository that no longer exists, not from paulo/app',
    })
    untouched()
  })

  it('merges the one into the integration branch when the same head has another into another base', async () => {
    api.repo(REPO).prepare()
    api.repo(REPO).pullRequest({ number: 4, headRef: 'factory/95', baseRef: 'develop' })
    api.repo(REPO).pullRequest({ number: 5, headRef: 'factory/95', baseRef: 'workspace' })
    api.repo(REPO).heads.set('factory/95', SHA)

    const opened = await api.openPullRequest(REPO, 't', {
      head: 'factory/95',
      base: 'workspace',
      title: 'Fix (#95)',
      body: '',
    })
    await integrate(work(REPO), SHA, opened)

    expect(opened.number).toBe(5)
    expect(api.callsTo('mergePullRequest').map(([number]) => number)).toEqual([5])
    expect(api.repo(REPO).pull(4)?.merged).toBe(false)
  })
})
