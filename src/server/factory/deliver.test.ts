import { describe, expect, it } from 'vitest'

import type { GithubApi, PullRequestState } from '../github/pulls'
import { FakeGithub } from '../../test/fake-github'

import { ReleaseRefused, releasePullRequest } from './deliver'

const REPO = 'paulo/app'
const at = { repository: REPO, token: 't', target: 'main' }

/** An api whose lookup answers `pr`, whatever it is asked, and that merges and pins nothing. */
const answering = (pr: Partial<PullRequestState>) =>
  ({
    findPullRequest: async () => ({
      number: 11,
      url: 'u',
      headSha: 'd1',
      draft: false,
      state: 'open',
      merged: false,
      baseRef: 'main',
      headRepo: REPO,
      ...pr,
    }),
  }) as unknown as GithubApi

const refusal = (pr: Partial<PullRequestState>) =>
  releasePullRequest({ api: answering(pr) }, { ...at, opened: { number: 11 } })

describe('releasePullRequest', () => {
  it('is the release pull request into the release branch, not one of the same head into another base', async () => {
    const api = new FakeGithub()
    const repo = api.repo(REPO).prepare()
    repo.pullRequest({ number: 12, headRef: 'develop', baseRef: 'workspace', headSha: 'w1' })
    repo.pullRequest({ number: 11, headRef: 'develop', baseRef: 'main', headSha: 'd1' })
    const opened = await api.openPullRequest(REPO, 't', {
      head: 'develop',
      base: 'main',
      title: 'Release',
      body: '',
    })

    expect(await releasePullRequest({ api }, { ...at, opened })).toMatchObject({
      number: 11,
      headSha: 'd1',
      baseRef: 'main',
    })
    expect(api.callsTo('findPullRequest')).toEqual([['develop', 'main']])
  })

  it('refuses one into another base, and says which', async () => {
    await expect(refusal({ baseRef: 'develop' })).rejects.toThrow(
      new ReleaseRefused(
        'the release pull request is not the expected one: pull request #11 goes into develop, not into main',
      ),
    )
  })

  it('refuses one from a fork, or from a fork that was deleted, and says which', async () => {
    await expect(refusal({ headRepo: 'stranger/app' })).rejects.toThrow(
      'the release pull request is not the expected one: pull request #11 comes from stranger/app, not from paulo/app',
    )
    await expect(refusal({ headRepo: undefined })).rejects.toThrow(
      'the release pull request is not the expected one: pull request #11 comes from a repository that no longer exists, not from paulo/app',
    )
  })

  it('still refuses one that is missing, another number, closed or a draft', async () => {
    await expect(refusal({ number: 12 })).rejects.toThrow('the release pull request was not found')
    await expect(refusal({ state: 'closed' })).rejects.toThrow('the release pull request is closed')
    await expect(refusal({ draft: true })).rejects.toThrow(/is a draft/)
    const none = { findPullRequest: async () => undefined } as unknown as GithubApi
    await expect(
      releasePullRequest({ api: none }, { ...at, opened: { number: 11 } }),
    ).rejects.toThrow('the release pull request was not found')
  })
})
