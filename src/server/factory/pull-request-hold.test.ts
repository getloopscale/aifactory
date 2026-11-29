import { describe, expect, it } from 'vitest'

import { FakeGithub, githubAnswered } from '../../test/fake-github'

import { holdPullRequest, pullRequestNumber } from './pull-request-hold'

const REPO = 'paulo/app'

function withPull(over: Parameters<ReturnType<FakeGithub['repo']>['pullRequest']>[0] = {}) {
  const github = new FakeGithub()
  const repo = github.repo(REPO).prepare()
  repo.heads.set('factory/7', 'abc123')
  const pull = repo.pullRequest({ number: 12, headRef: 'factory/7', baseRef: 'workspace', ...over })
  return { github, pull }
}

describe('pullRequestNumber', () => {
  it('reads the number from the link, and nothing from what is not one', () => {
    expect(pullRequestNumber('https://github.com/paulo/app/pull/12')).toBe(12)
    expect(pullRequestNumber('not a pull request')).toBeUndefined()
    expect(pullRequestNumber(null)).toBeUndefined()
    expect(pullRequestNumber(undefined)).toBeUndefined()
  })
})

describe('holdPullRequest (#1073)', () => {
  it('turns auto-merge off and makes a ready pull request a draft, in that order', async () => {
    const { github, pull } = withPull({ draft: false, autoMerge: true, autoMergeSha: 'abc123' })

    await holdPullRequest(github, REPO, 't', 12, { draft: true })

    expect(pull).toMatchObject({ draft: true, autoMerge: false, autoMergeSha: undefined })
    expect(github.calls.map((c) => c.method)).toEqual([
      'readPullRequest',
      'disableAutoMerge',
      'convertToDraft',
    ])
  })

  it('only turns auto-merge off when no draft is asked for', async () => {
    const { github, pull } = withPull({ autoMerge: true, autoMergeSha: 'abc123' })

    await holdPullRequest(github, REPO, 't', 12, { draft: false })

    expect(pull).toMatchObject({ draft: false, autoMerge: false })
    expect(github.callsTo('convertToDraft')).toHaveLength(0)
  })

  it('asks for nothing a pull request already is: a draft with auto-merge off', async () => {
    const { github } = withPull({ draft: true, autoMerge: false })

    await holdPullRequest(github, REPO, 't', 12, { draft: true })

    expect(github.calls.map((c) => c.method)).toEqual(['readPullRequest'])
  })

  it('drafts a pull request whose auto-merge is off', async () => {
    const { github, pull } = withPull({ draft: false, autoMerge: false })

    await holdPullRequest(github, REPO, 't', 12, { draft: true })

    expect(pull.draft).toBe(true)
    expect(github.callsTo('disableAutoMerge')).toHaveLength(0)
  })

  it('leaves a merged or closed pull request as it is, and says what it read', async () => {
    const merged = withPull({ state: 'closed', merged: true, mergeCommitSha: 'm1' })
    expect(await holdPullRequest(merged.github, REPO, 't', 12, { draft: true })).toMatchObject({
      merged: true,
    })
    expect(merged.github.calls.map((c) => c.method)).toEqual(['readPullRequest'])

    const closed = withPull({ state: 'closed', autoMerge: false })
    expect(await holdPullRequest(closed.github, REPO, 't', 12, { draft: true })).toMatchObject({
      state: 'closed',
      merged: false,
    })
    expect(closed.github.calls.map((c) => c.method)).toEqual(['readPullRequest'])
  })

  it('throws what GitHub refused: the work is not held', async () => {
    const { github, pull } = withPull({ autoMerge: true, autoMergeSha: 'abc123' })
    github.fail('disableAutoMerge', githubAnswered(502, 'changing paulo/app#12'))

    await expect(holdPullRequest(github, REPO, 't', 12, { draft: true })).rejects.toThrow(
      /502 changing paulo\/app#12/,
    )
    expect(pull.draft).toBe(false)

    const unread = withPull()
    unread.github.fail('readPullRequest', githubAnswered(502, 'reading paulo/app#12'))
    await expect(holdPullRequest(unread.github, REPO, 't', 12, { draft: true })).rejects.toThrow(
      /502 reading/,
    )
  })
})
