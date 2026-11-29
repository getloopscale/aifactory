import { createHash } from 'node:crypto'

/**
 * Who GitHub says can write to a repository. Only the author or someone with write access can edit an issue's
 * title or body, so an issue whose author is one of these was only ever edited by someone who can write.
 */
export const TRUSTED_ASSOCIATIONS: ReadonlySet<string> = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
])

/** The hash of an issue's title and body, as the task records it when the issue was labelled. */
export function issueTextHash(title: string, body: string | null | undefined): string {
  return createHash('sha256')
    .update(JSON.stringify([title, body ?? '']))
    .digest('hex')
}

/** What a run knows of the issue it is about to work on, and of the text the task was created from. */
export type IssueTrustFacts = {
  /** The hash recorded when the task was created or labelled again; null for a task from before #843. */
  recorded: string | null
  title: string
  body: string
  /** GitHub's `author_association` of the issue's author; absent when the reader does not say (Linear). */
  authorAssociation?: string
}

/** Whether the issue's author can write to the repository. A reader that does not say is not GitHub's. */
export const trustedAuthor = (association: string | undefined): boolean =>
  association === undefined || TRUSTED_ASSOCIATIONS.has(association)

/**
 * Why the run must stop for the owner, or undefined when it may go on. GitHub lets only the author and people
 * with write access edit an issue, and does not say who made an edit: so a text that differs from the one that
 * was labelled is accepted when the author can write, and is the owner's to read when the author cannot, since
 * the change may be the author's. A task with no recorded hash is read the same way as a changed one.
 */
export function changedIssueText(facts: IssueTrustFacts): string | undefined {
  if (trustedAuthor(facts.authorAssociation)) return undefined
  const now = issueTextHash(facts.title, facts.body)
  if (facts.recorded === now) return undefined
  const what =
    facts.recorded === null
      ? 'the task has no record of the title and body it was labelled with'
      : 'the title or body of the issue changed since it was labelled'
  return `${what}, and its author is ${facts.authorAssociation}, not OWNER, MEMBER or COLLABORATOR, so the change may be theirs: read the issue, and add the factory label again to start the task over on the text as it is`
}

/**
 * Whether a run on this issue gets no knowledge base: its author cannot write to the repository and the
 * repository is public, so a stranger wrote what the agents read and anybody reads what they post. A
 * visibility that could not be read is taken as public.
 */
export const publicUntrusted = (
  association: string | undefined,
  isPrivate: boolean | undefined,
): boolean => !trustedAuthor(association) && isPrivate !== true
