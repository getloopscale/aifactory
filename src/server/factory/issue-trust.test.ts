import { describe, expect, it } from 'vitest'

import { changedIssueText, issueTextHash, publicUntrusted, trustedAuthor } from './issue-trust'

const recorded = issueTextHash('Add truncate', 'Write truncate(text, max).')
const issue = { title: 'Add truncate', body: 'Write truncate(text, max).' }

describe('the hash of the labelled text', () => {
  it('is the same for the same title and body, and tells the two apart', () => {
    expect(issueTextHash('a', 'b')).toBe(issueTextHash('a', 'b'))
    expect(issueTextHash('a', 'b')).not.toBe(issueTextHash('ab', ''))
    expect(issueTextHash('a', null)).toBe(issueTextHash('a', ''))
  })
})

describe('changedIssueText: a run stops for the owner only on a change a stranger may have made', () => {
  it('goes on for an unchanged text, whoever wrote it', () => {
    expect(changedIssueText({ recorded, ...issue, authorAssociation: 'NONE' })).toBeUndefined()
  })

  it('goes on for a changed text when the author can write, since only they or a writer can edit it', () => {
    for (const authorAssociation of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
      const changed = { recorded, ...issue, body: 'edited', authorAssociation }
      expect(changedIssueText(changed)).toBeUndefined()
    }
  })

  it('goes on when the reader does not say who the author is (a Linear item)', () => {
    expect(changedIssueText({ recorded, ...issue, body: 'edited' })).toBeUndefined()
  })

  it('stops for a changed title or body of an author who cannot write, and says why', () => {
    for (const authorAssociation of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']) {
      const body = changedIssueText({ recorded, ...issue, body: 'edited', authorAssociation })
      const title = changedIssueText({ recorded, ...issue, title: 'Other', authorAssociation })
      for (const reason of [body, title]) {
        expect(reason).toContain('changed since it was labelled')
        expect(reason).toContain(`its author is ${authorAssociation}`)
        expect(reason).toContain('not OWNER, MEMBER or COLLABORATOR')
      }
    }
  })

  it('stops for a task with no recorded text when the author cannot write', () => {
    const reason = changedIssueText({ recorded: null, ...issue, authorAssociation: 'NONE' })
    expect(reason).toContain('no record of the title and body')
    expect(
      changedIssueText({ recorded: null, ...issue, authorAssociation: 'OWNER' }),
    ).toBeUndefined()
  })
})

describe('publicUntrusted: a run gets no knowledge base for a stranger on a public repository', () => {
  it('holds for an untrusted author on a public repository, or one whose visibility was not read', () => {
    expect(publicUntrusted('NONE', false)).toBe(true)
    expect(publicUntrusted('CONTRIBUTOR', undefined)).toBe(true)
  })

  it('does not hold on a private repository, or for an author who can write', () => {
    expect(publicUntrusted('NONE', true)).toBe(false)
    expect(publicUntrusted('MEMBER', false)).toBe(false)
    expect(publicUntrusted(undefined, false)).toBe(false)
  })

  it('trusts only the three associations of write access, and a reader that does not say', () => {
    expect(trustedAuthor('OWNER')).toBe(true)
    expect(trustedAuthor('NONE')).toBe(false)
    expect(trustedAuthor(undefined)).toBe(true)
  })
})
