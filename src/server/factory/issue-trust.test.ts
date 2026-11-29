import { describe, expect, it } from 'vitest'

import {
  appBotUserId,
  byFactory,
  changedIssueText,
  issueTextHash,
  publicUntrusted,
  recordFactoryEdit,
  textWritten,
  trustedAuthor,
} from './issue-trust'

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

describe("the factory's own App as an author (#932)", () => {
  it('reads the id of the App from GITHUB_APP_BOT_USER_ID, and none from a missing or non-numeric one', () => {
    expect(appBotUserId({ GITHUB_APP_BOT_USER_ID: '1234' })).toBe(1234)
    expect(appBotUserId({})).toBeUndefined()
    expect(appBotUserId({ GITHUB_APP_BOT_USER_ID: 'loopscalefactory[bot]' })).toBeUndefined()
    expect(appBotUserId({ GITHUB_APP_BOT_USER_ID: '' })).toBeUndefined()
  })

  it('is the factory only when both ids are known and equal', () => {
    expect(byFactory(1234, 1234)).toBe(true)
    expect(byFactory(99, 1234)).toBe(false)
    expect(byFactory(undefined, 1234)).toBe(false)
    expect(byFactory(1234, undefined)).toBe(false)
    expect(byFactory(undefined, undefined)).toBe(false)
  })

  it('trusts an issue the App opened as a CONTRIBUTOR: its run on a public repository gets the knowledge base', () => {
    expect(trustedAuthor('CONTRIBUTOR', true)).toBe(true)
    expect(publicUntrusted('CONTRIBUTOR', false, true)).toBe(false)
    expect(publicUntrusted('CONTRIBUTOR', false, false)).toBe(true)
  })

  it('goes on after a change of an issue the App opened, and still stops for a contributor', () => {
    const facts = { recorded, ...issue, body: 'edited', authorAssociation: 'CONTRIBUTOR' }
    expect(changedIssueText({ ...facts, byFactory: true })).toBeUndefined()
    expect(changedIssueText({ ...facts, byFactory: false })).toContain('CONTRIBUTOR')
  })
})

describe("an edit the factory makes to a task's issue (#932)", () => {
  const before = { title: 'T', body: 'Do it.' }

  it('is the title read and the body sent, or the read-back when it is the same text stored with CRLF', () => {
    const sent = 'Do it.\n\nBlocked by #3'
    expect(textWritten(before, sent)).toEqual({ title: 'T', body: sent })
    const crlf = { title: 'T', body: 'Do it.\r\n\r\nBlocked by #3' }
    expect(textWritten(before, sent, crlf)).toEqual(crlf)
  })

  it('does not take a read-back someone else changed', () => {
    const sent = 'Do it.\n\nBlocked by #3'
    const edited = { title: 'T', body: `${sent}\n\nand more` }
    expect(textWritten(before, sent, edited)).toEqual({ title: 'T', body: sent })
    expect(textWritten(before, sent, { title: 'Other', body: sent })).toEqual({
      title: 'T',
      body: sent,
    })
  })

  it('records the hash of the text it wrote, only over the hash of the text it started from', async () => {
    const calls: { set?: unknown; where?: unknown }[] = []
    const db = {
      update: () => ({
        set: (set: unknown) => ({
          where: async (where: unknown) => {
            calls.push({ set, where })
          },
        }),
      }),
    }
    const written = { title: 'T', body: 'Do it.\n\nBlocked by #3' }
    await recordFactoryEdit(db as never, 7, before, written)
    expect(calls).toHaveLength(1)
    expect(calls[0].set).toEqual({ issueTextHash: issueTextHash(written.title, written.body) })
    // The guard on the recorded hash is a condition of the update.
    const { PgDialect } = await import('drizzle-orm/pg-core')
    const { params } = new PgDialect().sqlToQuery(calls[0].where as never)
    expect(params).toEqual([7, issueTextHash(before.title, before.body)])
  })

  it('leaves the next run going on after the edit, and stopping after an edit of the author', () => {
    const written = { title: 'T', body: 'Do it.\n\nBlocked by #3' }
    const after = issueTextHash(written.title, written.body)
    const stranger = { recorded: after, authorAssociation: 'NONE' }
    expect(changedIssueText({ ...stranger, ...written })).toBeUndefined()
    expect(
      changedIssueText({ ...stranger, title: 'T', body: `${written.body}\n\nmine` }),
    ).toContain('changed since it was labelled')
  })
})
