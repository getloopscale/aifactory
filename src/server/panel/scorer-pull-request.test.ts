import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { FakeGithub } from '../../test/fake-github'
import { SCORER_FILES, ScorerFormRefused, type ScorerForm } from '../scoring/scorer-draft'

import {
  SCORER_BRANCH,
  openScorerDraft,
  pendingScorers,
  type ScorerDraftDeps,
} from './scorer-pull-request'

const REPO = 'getloopscale/loopfactory'

const form = (over: Partial<ScorerForm> = {}): ScorerForm => ({
  name: 'Test discipline',
  question: 'Did the agent run the tests of what it changed?',
  roles: ['builder'],
  needsIssue: true,
  assess: 'Whether the agent ran the tests of the files it changed.',
  outOfScope: 'Whether the tests pass.',
  labels: [
    { name: 'Ran them', score: 1, meaning: 'it ran them all', cannotTell: false },
    { name: 'None', score: 0, meaning: 'it ran none', cannotTell: false },
    { name: 'Cannot tell', score: 0, meaning: 'not shown', cannotTell: true },
  ],
  ...over,
})

/** The factory's repository on the fake GitHub, its integration branch holding the files as they are here. */
function setup() {
  const github = new FakeGithub()
  const repo = github
    .repo(REPO)
    .prepare()
    .files(
      'workspace',
      Object.fromEntries(Object.values(SCORER_FILES).map((p) => [p, readFileSync(p, 'utf8')])),
    )
  const deps: ScorerDraftDeps = {
    api: github,
    repository: REPO,
    base: async () => 'workspace',
    token: async () => 'tok',
  }
  return { github, repo, deps }
}

describe('a scorer written on the page becomes a draft pull request (#1102)', () => {
  it('opens one draft from a branch of its own, with the three files changed', async () => {
    const { github, repo, deps } = setup()

    const opened = await openScorerDraft(deps, form())

    expect(opened).toMatchObject({ key: 'test_discipline', existing: false })
    expect(repo.pulls).toHaveLength(1)
    const [pull] = repo.pulls
    expect(pull).toMatchObject({
      headRef: `${SCORER_BRANCH}test_discipline`,
      baseRef: 'workspace',
      draft: true,
      state: 'open',
      number: opened.number,
    })
    expect(pull!.body).toContain('pnpm evals:check')
    await expect(github.changedFiles(REPO, 'tok', 'workspace', pull!.headRef)).resolves.toEqual(
      Object.values(SCORER_FILES).map((path) => ({ path, status: 'modified' })),
    )
    const scorers = await github.readFile(REPO, 'tok', SCORER_FILES.scorers, pull!.headRef)
    expect(scorers).toContain("key: 'test_discipline'")
    expect(repo.heads.get('workspace')).toBe('b'.repeat(40))
    expect(github.calls.some((c) => /merge/i.test(c.method))).toBe(false)
  })

  it('answers the draft already open for the same name and opens no second one', async () => {
    const { repo, deps } = setup()
    const first = await openScorerDraft(deps, form())

    const again = await openScorerDraft(deps, form({ name: 'test  DISCIPLINE' }))

    expect(again).toEqual({ ...first, existing: true })
    expect(repo.pulls).toHaveLength(1)
  })

  it('starts again from the base when the draft of the name was closed', async () => {
    const { repo, deps } = setup()
    await openScorerDraft(deps, form())
    repo.pulls[0]!.state = 'closed'

    const again = await openScorerDraft(deps, form())

    expect(again.existing).toBe(false)
    expect(repo.pulls.filter((p) => p.state === 'open')).toHaveLength(1)
  })

  it('refuses a form that is not a scorer before it asks GitHub anything', async () => {
    const { github, deps } = setup()
    await expect(openScorerDraft(deps, form({ roles: [] }))).rejects.toThrow(ScorerFormRefused)
    expect(github.calls).toEqual([])
  })

  it('writes nothing when GitHub refuses the commit', async () => {
    const { github, repo, deps } = setup()
    github.fail('createCommit', new Error('GitHub answered 403 writing a tree'))

    await expect(openScorerDraft(deps, form())).rejects.toThrow('403')
    expect(repo.heads.has(`${SCORER_BRANCH}test_discipline`)).toBe(false)
    expect(repo.pulls).toEqual([])
  })

  it('lists the scorers whose draft is open, and no other pull request', async () => {
    const { github, repo, deps } = setup()
    const opened = await openScorerDraft(deps, form())
    repo.heads.set('factory/7', 'abc')
    await github.openPullRequest(REPO, 'tok', {
      head: 'factory/7',
      base: 'workspace',
      title: 'other',
      body: '',
    })

    expect(await pendingScorers(deps)).toEqual([
      { key: 'test_discipline', name: 'Test discipline', number: opened.number, url: opened.url },
    ])
    repo.pulls[0]!.state = 'closed'
    expect(await pendingScorers(deps)).toEqual([])
  })
})
