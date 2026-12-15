import type { GithubApi, PullRequestDetail } from '../github/pulls'

/** What holding a pull request asks of GitHub. */
export type HoldApi = Pick<GithubApi, 'readPullRequest' | 'disableAutoMerge' | 'convertToDraft'>

/** The number of a pull request from its link, or undefined when the link is not one. */
export function pullRequestNumber(url: string | null | undefined): number | undefined {
  const found = /\/pull\/(\d+)$/.exec(url ?? '')
  return found ? Number(found[1]) : undefined
}

/**
 * Makes sure nothing merges an open pull request on its own (getloopscale/loopfactory#1073): its auto-merge is
 * turned off and, with `draft`, it is a draft, whatever an earlier pass left on it. Auto-merge an earlier pass
 * turned on outlives a push and a handoff, and GitHub merges the new head once its checks pass. It reads the
 * pull request first and asks only for what is not so already; a merged or closed one is left as it is, and
 * what was read comes back so the caller can tell. A refusal of GitHub is thrown: the work is not held.
 */
export async function holdPullRequest(
  api: HoldApi,
  repo: string,
  token: string,
  number: number,
  { draft }: { draft: boolean },
): Promise<PullRequestDetail> {
  const pull = await api.readPullRequest(repo, token, number)
  if (pull.merged || pull.state !== 'open') return pull
  // Off first: a draft stops a merge only while it stays one, and a person may mark it ready.
  if (pull.autoMerge) await api.disableAutoMerge(repo, token, number)
  if (draft && pull.draft !== true) await api.convertToDraft(repo, token, number)
  return pull
}
