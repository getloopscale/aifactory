import { fetchRepositoryPrivate as defaultFetchRepositoryPrivate } from '../github/issues'
import { publicUntrusted, trustedAuthor } from './issue-trust'

/** How `knowledgeAllowed` reads a repository's visibility; undefined when it could not be read. */
export type VisibilityReader = {
  fetchRepositoryPrivate?: (repo: string, token: string) => Promise<boolean | undefined>
}

/**
 * Whether the agents a task starts get the knowledge base: its run, a conversation and a terminal on its kept
 * session. An issue a stranger wrote, on a public repository, is read by agents whose questions and pull
 * requests anybody reads, so they open no feed (#843, #933). The visibility is read only for such an author,
 * and one that could not be read is taken as public.
 */
export async function knowledgeAllowed(
  deps: VisibilityReader,
  repository: string,
  issue: { number: number; authorAssociation?: string },
  token: string,
): Promise<boolean> {
  if (trustedAuthor(issue.authorAssociation)) return true
  const readPrivate = deps.fetchRepositoryPrivate ?? defaultFetchRepositoryPrivate
  const isPrivate = await readPrivate(repository, token).catch(() => undefined)
  const untrusted = publicUntrusted(issue.authorAssociation, isPrivate)
  if (untrusted) {
    console.log(JSON.stringify({ event: 'knowledge_withheld', repository, issue: issue.number }))
  }
  return !untrusted
}
