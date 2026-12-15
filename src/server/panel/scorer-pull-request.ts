import type { PendingScorer, ScorerDraftOpened } from '../../shared/panel'
import type { GithubApi } from '../github/pulls'
import {
  SCORER_FILES,
  keyOf,
  scorerChanges,
  scorerFormRefusal,
  ScorerBaseChanged,
  ScorerFormRefused,
  type ScorerFiles,
  type ScorerForm,
} from '../scoring/scorer-draft'

/**
 * A scorer written on the Self-improvement page becomes a draft pull request on the factory's repository (#1102),
 * from a branch of its own. It opens and never merges: a rubric is agent configuration, so the owner runs
 * `pnpm evals:check` and merges it, and nothing judges with the scorer before that is deployed. It lives under
 * `panel/`, not `scoring/`, which opens no pull request.
 */

/** The branches of scorer drafts: one per scorer key. */
export const SCORER_BRANCH = 'factory-scorer/'

const TITLE = 'Self-improvement: a new scorer, '

export type ScorerDraftDeps = {
  api: Pick<
    GithubApi,
    | 'branchHead'
    | 'readFile'
    | 'createCommit'
    | 'createBranch'
    | 'deleteBranch'
    | 'openPullRequest'
    | 'openPullRequestsBetween'
    | 'openPullRequestsInto'
  >
  /** The factory's own repository. */
  repository: string
  /** Its integration branch, where the draft goes. */
  base(): Promise<string>
  token(): Promise<string>
}

const branchOf = (key: string) => `${SCORER_BRANCH}${key}`

async function baseFiles(deps: ScorerDraftDeps, token: string, sha: string): Promise<ScorerFiles> {
  const entries = await Promise.all(
    Object.entries(SCORER_FILES).map(async ([name, path]) => {
      const content = await deps.api.readFile(deps.repository, token, path, sha)
      if (content === undefined) throw new ScorerBaseChanged(`${path} is not on the base`)
      return [name, content] as const
    }),
  )
  return Object.fromEntries(entries) as ScorerFiles
}

function body(form: ScorerForm): string {
  const files = Object.values(SCORER_FILES)
    .map((path) => `- \`${path}\``)
    .join('\n')
  return [
    `The owner wrote the scorer **${keyOf(form.name)}** on the Self-improvement page (#1102).`,
    '',
    `It asks: ${form.question.trim()}`,
    '',
    files,
    '',
    'A rubric is agent configuration: run `pnpm evals:check` before merging (#139). Nothing judges with this scorer until this pull request is merged and deployed. Translate its names in `pt-BR.ts` if they were written in English. A test that lists every scorer (`scoring/apply.integration.test.ts`) may need the new one added.',
  ].join('\n')
}

/**
 * Opens the draft of a scorer, or answers the one already open for its key. A form that is not a scorer is
 * `ScorerFormRefused`, before anything is read or written on GitHub.
 */
export async function openScorerDraft(
  deps: ScorerDraftDeps,
  form: ScorerForm,
): Promise<ScorerDraftOpened> {
  const refusal = scorerFormRefusal(form)
  if (refusal) throw new ScorerFormRefused(refusal)
  const key = keyOf(form.name)
  const branch = branchOf(key)
  const [token, base] = await Promise.all([deps.token(), deps.base()])
  const [open] = await deps.api.openPullRequestsBetween(deps.repository, token, branch, base)
  if (open) return { key, number: open.number, url: open.url, existing: true }

  const head = await deps.api.branchHead(deps.repository, token, base)
  if (head === undefined) throw new ScorerBaseChanged(`${base} is not on ${deps.repository}`)
  const files = scorerChanges(form, await baseFiles(deps, token, head))
  // A branch with no open pull request is what a closed draft left: the new draft starts it again from the base.
  if ((await deps.api.branchHead(deps.repository, token, branch)) !== undefined) {
    await deps.api.deleteBranch(deps.repository, token, branch)
  }
  const title = `${TITLE}${form.name.replace(/\s+/g, ' ').trim()}`
  const sha = await deps.api.createCommit(deps.repository, token, {
    parent: head,
    message: title,
    files,
  })
  await deps.api.createBranch(deps.repository, token, branch, sha)
  const opened = await deps.api.openPullRequest(deps.repository, token, {
    head: branch,
    base,
    title,
    body: body(form),
    draft: true,
  })
  return { key, number: opened.number, url: opened.url, existing: false }
}

/** The scorers whose draft is open on the factory's repository: waiting for the owner's review. */
export async function pendingScorers(deps: ScorerDraftDeps): Promise<PendingScorer[]> {
  const [token, base] = await Promise.all([deps.token(), deps.base()])
  const open = await deps.api.openPullRequestsInto(deps.repository, token, base)
  return open
    .filter(
      (pull) =>
        pull.headRef.startsWith(SCORER_BRANCH) &&
        pull.headRepo?.toLowerCase() === deps.repository.toLowerCase(),
    )
    .map((pull) => ({
      key: pull.headRef.slice(SCORER_BRANCH.length),
      name: pull.title.startsWith(TITLE) ? pull.title.slice(TITLE.length) : pull.title,
      number: pull.number,
      url: pull.url,
    }))
}
