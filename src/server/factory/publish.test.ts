import { describe, expect, it } from 'vitest'

import type { GithubApi, PullRequestState } from '../github/pulls'
import { FakeGithub } from '../../test/fake-github'

import { mergeVersionPullRequest } from './publish'

const REPO = 'paulo/app'
const STARTED = new Date('2026-11-20T10:00:00Z')
const publication = { repository: REPO, releaseBranch: 'main', startedAt: STARTED }

/** An api whose only Version Packages pull request is `pr`, merged or not. */
const answering = (pr: Partial<PullRequestState>) => {
  const merges: number[] = []
  const api = {
    findPullRequest: async () => ({
      number: 9,
      url: 'u',
      headSha: 'v1',
      draft: false,
      state: 'open',
      merged: false,
      baseRef: 'main',
      headRepo: REPO,
      ...pr,
    }),
    mergePullRequest: async (_repo: string, _token: string, number: number) => {
      merges.push(number)
      return { sha: 'm' }
    },
  } as unknown as GithubApi
  return { api, merges }
}

describe('mergeVersionPullRequest', () => {
  it('takes the Version Packages pull request into the release branch, not one of the same head into another base', async () => {
    const api = new FakeGithub()
    const repo = api.repo(REPO).prepare()
    repo.pullRequest({ number: 5, headRef: 'changeset-release/main', baseRef: 'develop' })
    repo.pullRequest({
      number: 4,
      headRef: 'changeset-release/main',
      baseRef: 'main',
      state: 'closed',
      merged: true,
      mergedAt: new Date('2026-11-20T11:00:00Z'),
    })

    expect(await mergeVersionPullRequest({ api }, publication, 't')).toEqual({ merged: 4 })
    expect(api.callsTo('findPullRequest')).toEqual([['changeset-release/main', 'main']])
  })

  it('neither merges nor takes as merged one that comes from a fork, and says why it waits', async () => {
    const open = answering({ headRepo: 'stranger/app' })
    expect(await mergeVersionPullRequest({ api: open.api }, publication, 't')).toEqual({
      wait: 'Version Packages #9 is not the expected one: pull request #9 comes from stranger/app, not from paulo/app',
    })
    const merged = answering({
      headRepo: undefined,
      merged: true,
      state: 'closed',
      mergedAt: STARTED,
    })
    expect(await mergeVersionPullRequest({ api: merged.api }, publication, 't')).toEqual({
      wait: 'Version Packages #9 is not the expected one: pull request #9 comes from a repository that no longer exists, not from paulo/app',
    })
    expect([...open.merges, ...merged.merges]).toEqual([])
  })

  it('refuses one into another base that a lookup answered anyway', async () => {
    const { api, merges } = answering({ baseRef: 'develop', merged: true, mergedAt: STARTED })
    expect(await mergeVersionPullRequest({ api }, publication, 't')).toEqual({
      wait: 'Version Packages #9 is not the expected one: pull request #9 goes into develop, not into main',
    })
    expect(merges).toEqual([])
  })
})
