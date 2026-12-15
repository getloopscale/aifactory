import { and, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm'

import type { Database } from '../db'
import { promotionFinding, repository, task } from '../db/schema'
import type { GithubApp } from '../github/app'
import type { IssuesApi } from '../github/issues-api'
import type { FailedRun, PromotionApi, PromotionPull, RerunAnswer } from '../github/promotion-api'
import type { GithubApi } from '../github/pulls'
import { FACTORY_LABEL } from '../ingest/decide'

import type { CoordinatorMode } from '../coordinator/mode'

import { integrationBranch } from './branches'
import { readEvidence } from './check-evidence'
import { openIncident } from '../line/incident'
import { watchLine } from './promotion-line'
import {
  findingSignature,
  issueBody,
  issueTitle,
  needsPerson,
  promotionPullRequests,
  recurrenceComment,
  recurrenceIsNewIssue,
  togetherBody,
  togetherTitle,
  withEvidence,
  type FailedCheck,
  type FailureAt,
  type IssueLink,
  type Rerun,
  type SeenCheck,
} from './promotion'

/** The label the scheduler sorts first. */
const FIRST = {
  name: 'priority:1',
  color: 'b60205',
  description: 'The factory takes this issue first',
}

export type PromotionWatchDeps = {
  db: Database
  app: GithubApp
  api: PromotionApi
  github: Pick<GithubApi, 'defaultBranch' | 'commentOnIssue' | 'closeIssue'>
  issues: Pick<IssuesApi, 'createIssue' | 'ensureLabel'>
  /** New issues one pass may open in one repository, so a broken pipeline does not flood the tracker. */
  maxNewIssuesPerRepository: number
  /** Whether a red promotion of the integration branch stops the line (`promotion-line.ts`). Off when unset. */
  lineMode?: CoordinatorMode
}

export type PromotionWatchResult = {
  /** Workflow runs whose failed jobs were run again before they count. */
  reruns: number
  opened: string[]
  commented: string[]
  /** New failures left for a later pass because the cap was reached. */
  capped: number
  /** What the stopped line did (`promotion-line.ts`). */
  line: string[]
  errors: string[]
  /** Why a step was left out, one per repository per pass: information, never an error. */
  notes?: string[]
}

/**
 * The log lines a pass leaves: its errors, and what it did when it did anything. A pass that found
 * nothing to do says nothing, every five minutes.
 */
export function passLog(result: PromotionWatchResult): { level: 'log' | 'error'; line: string }[] {
  const { errors, ...done } = result
  const lines: { level: 'log' | 'error'; line: string }[] = []
  if (errors.length > 0) {
    lines.push({
      level: 'error',
      line: JSON.stringify({ event: 'watch_promotions_failed', errors }),
    })
  }
  if (done.notes && done.notes.length > 0) {
    lines.push({
      level: 'log',
      line: JSON.stringify({ event: 'watch_promotions_rerun_skipped', notes: done.notes }),
    })
  }
  const { notes: _notes, ...counted } = done
  const acted =
    counted.reruns +
      counted.opened.length +
      counted.commented.length +
      counted.capped +
      counted.line.length >
    0
  if (acted)
    lines.push({ level: 'log', line: JSON.stringify({ event: 'watch_promotions', ...counted }) })
  return lines
}

/** A failed check with its evidence, and what became of its rerun. */
type Seen = SeenCheck

/**
 * A failure no finding knows yet, with the signature its finding will carry, or one whose claim never got
 * its issue (`stale`, the finding to take over).
 */
type Fresh = { check: Seen; signature: string; stale?: Finding }

/**
 * How long a claim may wait for its issue. Older, the pass that took it stopped between the claim and the
 * issue, so a later pass takes it over and files it (#883).
 */
export const CLAIM_STALE_MS = 5 * 60_000

/** Whether a finding was claimed and never got its issue, long enough ago that nobody is still filing it. */
const isStaleClaim = (
  finding: { issueNumber: number | null; updatedAt: Date },
  now: Date,
): boolean =>
  finding.issueNumber === null && now.getTime() - finding.updatedAt.getTime() > CLAIM_STALE_MS

/** How many times the issue just created is written to its findings before the pass gives up. */
const LINK_ATTEMPTS = 3

/**
 * The issue was created but its number could not be stored. The claim is kept, so the next pass does not
 * open a second issue for the same failure at once.
 */
class LinkFailed extends Error {}

type Where = { head: string; base: string }

/** One repository in one pass: where to write, and how many issues it opened so far. */
type Pass = {
  deps: PromotionWatchDeps
  repo: string
  token: string
  /** Whether the token carries `actions: write`, which a rerun needs. */
  canRerun: boolean
  result: PromotionWatchResult
  opened: number
  /** The repository's integration branch, whose promotion into the pre-release can stop the line. */
  integration: string
}

/**
 * Looks at the open promotion pull requests of every enabled repository. A check that failed on a head
 * commit becomes an issue the factory's agents fix (or, for what no change can fix, an issue for a person),
 * once: the same failure later is a comment on its issue while its fix is not integrated, and a new issue
 * once it is. An Actions job is rerun once before it counts.
 * Nothing in here reads a log with a model, and nothing merges.
 */
export async function pollPromotions(deps: PromotionWatchDeps): Promise<PromotionWatchResult> {
  const result: PromotionWatchResult = {
    reruns: 0,
    opened: [],
    commented: [],
    capped: 0,
    line: [],
    errors: [],
  }
  const repositories = await deps.db
    .select({
      fullName: repository.fullName,
      baseBranch: repository.baseBranch,
      releaseBranch: repository.releaseBranch,
    })
    .from(repository)
    .where(eq(repository.enabled, true))
  for (const row of repositories) {
    try {
      await watchRepository(deps, row, result)
    } catch (error) {
      result.errors.push(
        `${row.fullName}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return result
}

async function watchRepository(
  deps: PromotionWatchDeps,
  row: { fullName: string; baseBranch: string | null; releaseBranch: string | null },
  result: PromotionWatchResult,
) {
  const { token, actionsWrite } = await deps.app.installationToken(row.fullName)
  const release = row.releaseBranch ?? (await deps.github.defaultBranch(row.fullName, token))
  const pass: Pass = {
    deps,
    repo: row.fullName,
    token,
    result,
    opened: 0,
    canRerun: actionsWrite === true,
    integration: integrationBranch(row),
  }
  for (const promotion of promotionPullRequests(pass.integration, release)) {
    const pull = await deps.api.openPullRequest(row.fullName, token, promotion.head, promotion.base)
    if (!pull) {
      await settleMergedLine(pass, promotion)
      continue
    }
    const seen = withEvidence(await failuresOf(pass, pull.headSha))
    const lineTook = await stopsLine(pass, seen, pull, promotion)
    const fresh: Fresh[] = []
    for (const check of seen) {
      if (lineTook && !needsPerson(check.name)) continue
      const signature = findingSignature(check.name, check.evidence)
      const known = await knownFinding(pass, check.name, signature)
      const unfiled = !known || isStaleClaim(known, new Date())
      if (unfiled && !needsPerson(check.name)) fresh.push({ check, signature, stale: known })
      else await report(pass, check, at(pull, promotion, check.rerun), signature, known)
    }
    await fileTogether(pass, fresh, pull, promotion)
  }
}

/**
 * The red promotion of the integration branch stops the line: its failures go to one incident instead of one
 * issue per check. A failure only a person can fix keeps its own issue.
 */
async function stopsLine(pass: Pass, seen: Seen[], pull: PromotionPull, promotion: Where) {
  if (promotion.head !== pass.integration || !pass.deps.lineMode) return false
  return watchLine(
    {
      db: pass.deps.db,
      api: pass.deps.api,
      github: pass.deps.github,
      issues: pass.deps.issues,
      repo: pass.repo,
      token: pass.token,
      mode: pass.deps.lineMode,
      done: pass.result.line,
    },
    seen.filter((check) => !needsPerson(check.name)),
    { pull, head: promotion.head, base: promotion.base },
  )
}

/**
 * A line stopped by a promotion that GitHub merged green between two passes. No promotion is open, so nothing
 * above reads its checks; the incident would stay open until the next promotion (getloopscale/loopfactory#394).
 * The promotion merged after the incident opened with no failed check is read as that head, so the line decides
 * over it as over an open one; one that merged red, or before the incident, changes nothing.
 */
async function settleMergedLine(pass: Pass, promotion: Where) {
  if (promotion.head !== pass.integration || !pass.deps.lineMode) return
  const incident = await openIncident(pass.deps.db, pass.repo)
  if (!incident) return
  const merged = await pass.deps.api.lastMergedPullRequest(
    pass.repo,
    pass.token,
    promotion.head,
    promotion.base,
  )
  if (!merged || merged.mergedAt <= incident.openedAt) return
  const failed = await pass.deps.api.failedChecks(pass.repo, pass.token, merged.headSha)
  if (failed.length > 0) return
  await stopsLine(pass, [], merged, promotion)
}

const at = (
  pull: PromotionPull,
  promotion: { head: string; base: string },
  rerun: Rerun,
): FailureAt => ({
  pullRequest: { number: pull.number, url: pull.url },
  head: promotion.head,
  base: promotion.base,
  sha: pull.headSha,
  rerun,
})

/**
 * The checks that failed on a commit, with their evidence. An Actions job on its first attempt is not one
 * yet: its run is rerun (once, however many of its jobs failed) and a later pass reads the second attempt.
 * When GitHub refuses the rerun, the first attempt is the evidence, and the refusal is one of the pass's
 * errors, so the owner sees the permission the App lacks.
 */
async function failuresOf(pass: Pass, sha: string): Promise<Seen[]> {
  const { api } = pass.deps
  const reruns = new Map<number, RerunAnswer>()
  const seen: Seen[] = []
  for (const run of await api.failedChecks(pass.repo, pass.token, sha)) {
    const failure = run.actions
      ? await jobFailure(pass, run, reruns)
      : await checkFailure(pass, run)
    if (failure) seen.push(failure)
  }
  return seen
}

async function checkFailure(pass: Pass, run: FailedRun): Promise<Seen> {
  const evidence = await readEvidence(pass.deps.api, pass.repo, pass.token, run)
  return { name: run.name, url: run.url, evidence, rerun: 'not-actions' }
}

/** An Actions job's failure, or nothing yet when its run was just rerun. */
async function jobFailure(
  pass: Pass,
  run: FailedRun,
  reruns: Map<number, RerunAnswer>,
): Promise<Seen | undefined> {
  const { api } = pass.deps
  const job = await api.jobAttempt(pass.repo, pass.token, run.id)
  let rerun: Rerun = 'failed-again'
  if (job.attempt < 2 && !pass.canRerun) {
    skipRerun(pass)
    rerun = 'skipped'
  } else if (job.attempt < 2) {
    const answer = reruns.get(job.runId) ?? (await rerunOnce(pass, job.runId, reruns))
    if (answer.started) return undefined
    rerun = 'refused'
  }
  const evidence = await readEvidence(api, pass.repo, pass.token, run)
  return { name: run.name, url: run.url, evidence, rerun }
}

/** Said once per repository per pass, as information. */
function skipRerun(pass: Pass) {
  const note = `${pass.repo}: the installation has not granted actions: write, so failed jobs are not rerun; grant it in the App's installation settings`
  const notes = (pass.result.notes ??= [])
  if (!notes.includes(note)) notes.push(note)
}

async function rerunOnce(pass: Pass, runId: number, reruns: Map<number, RerunAnswer>) {
  const answer = await pass.deps.api.rerunFailedJobs(pass.repo, pass.token, runId)
  reruns.set(runId, answer)
  if (answer.started) pass.result.reruns++
  else pass.result.errors.push(`${pass.repo}: ${answer.refusal}`)
  return answer
}

async function knownFinding(pass: Pass, checkName: string, signature: string) {
  const [known] = await pass.deps.db
    .select()
    .from(promotionFinding)
    .where(
      and(
        eq(promotionFinding.repository, pass.repo),
        eq(promotionFinding.checkName, checkName),
        eq(promotionFinding.signature, signature),
      ),
    )
  return known
}

type Finding = NonNullable<Awaited<ReturnType<typeof knownFinding>>>

/**
 * Files a failure once: a new one opens an issue, a known one on a new commit comments on its issue, or
 * opens a new one when that issue is closed or its fix is already integrated (`recurrenceIsNewIssue`).
 */
async function report(
  pass: Pass,
  check: FailedCheck,
  where: FailureAt,
  signature: string,
  known: Finding | undefined,
) {
  if (!known || isStaleClaim(known, new Date()))
    return fileNew(pass, check, where, signature, known)
  if (known.issueNumber === null || known.issueUrl === null || known.lastSha === where.sha) return
  const previous: IssueLink = { number: known.issueNumber, url: known.issueUrl }
  const issueOpen = await pass.deps.api.issueOpen(pass.repo, pass.token, previous.number)
  const fixIntegrated = issueOpen && (await integrated(pass, previous.number))
  if (recurrenceIsNewIssue({ issueOpen, fixIntegrated })) {
    return fileAgain(pass, check, where, known, previous)
  }
  return commentAgain(pass, check, where, { ...known, issueNumber: previous.number })
}

/** Whether the factory's task for an issue of this repository has been merged into the integration branch. */
async function integrated(pass: Pass, issueNumber: number): Promise<boolean> {
  const [merged] = await pass.deps.db
    .select({ id: task.id })
    .from(task)
    .where(
      and(
        eq(task.repository, pass.repo),
        eq(task.issueNumber, issueNumber),
        isNotNull(task.mergedSha),
      ),
    )
  return merged !== undefined
}

const capReached = (pass: Pass) => {
  if (pass.opened < pass.deps.maxNewIssuesPerRepository) return false
  pass.result.capped++
  return true
}

async function fileNew(
  pass: Pass,
  check: FailedCheck,
  where: FailureAt,
  signature: string,
  stale?: Finding,
) {
  if (capReached(pass)) return
  const claim = await claimOne(
    pass,
    { check, signature, stale },
    !needsPerson(check.name),
    where.sha,
  )
  if (!claim) return
  try {
    await openIssue(pass, check, where, claim.id)
  } catch (error) {
    await dropClaims(pass, [claim.id], error)
    throw error
  }
}

/**
 * Taken before the issue is opened, so that two passes cannot open two: a new finding is inserted, and a
 * stale one is taken over only while it is still stale and has no issue, so two passes cannot both take it.
 */
async function claimOne(
  pass: Pass,
  { check, signature, stale }: { check: FailedCheck; signature: string; stale?: Finding },
  forFactory: boolean,
  sha: string,
) {
  const { db } = pass.deps
  if (stale) {
    const now = new Date()
    const [taken] = await db
      .update(promotionFinding)
      .set({ lastSha: sha, updatedAt: now })
      .where(
        and(
          eq(promotionFinding.id, stale.id),
          isNull(promotionFinding.issueNumber),
          lt(promotionFinding.updatedAt, new Date(now.getTime() - CLAIM_STALE_MS)),
        ),
      )
      .returning({ id: promotionFinding.id })
    return taken
  }
  const [claim] = await db
    .insert(promotionFinding)
    .values({ repository: pass.repo, checkName: check.name, signature, forFactory, lastSha: sha })
    .onConflictDoNothing()
    .returning({ id: promotionFinding.id })
  return claim
}

/** Gives the claims back after a failure before the issue existed; one whose issue exists is kept. */
async function dropClaims(pass: Pass, ids: number[], error: unknown) {
  if (error instanceof LinkFailed) return
  await pass.deps.db.delete(promotionFinding).where(inArray(promotionFinding.id, ids))
}

/**
 * The new failures of one head that the factory can fix become one issue, since its promotion merges only
 * once all of them pass: one task per check would fix its own and still fail on the others, which fail on
 * the base too, so each would wait for the base and none would ever merge. Each check keeps its finding,
 * pointing at that issue, so a recurrence is still told check by check.
 */
async function fileTogether(pass: Pass, fresh: Fresh[], pull: PromotionPull, promotion: Where) {
  if (fresh.length === 1) {
    const [{ check, signature, stale }] = fresh
    return fileNew(pass, check, at(pull, promotion, check.rerun), signature, stale)
  }
  if (fresh.length === 0 || capReached(pass)) return
  const claimed = await claimAll(pass, fresh, pull.headSha)
  if (claimed.length === 0) return
  const ids = claimed.map((c) => c.id)
  try {
    await createAndLink(pass, issueText(claimed, pull, promotion), true, ids)
  } catch (error) {
    await dropClaims(pass, ids, error)
    throw error
  }
}

/** Claims each failure before the issue is opened, so that two passes cannot open two. */
async function claimAll(pass: Pass, fresh: Fresh[], sha: string) {
  const claimed: { id: number; check: Seen }[] = []
  for (const one of fresh) {
    const claim = await claimOne(pass, one, true, sha)
    if (claim) claimed.push({ id: claim.id, check: one.check })
  }
  return claimed
}

/** The text of the issue for the claimed failures: a single one keeps the issue of one check. */
function issueText(claimed: { check: Seen }[], pull: PromotionPull, promotion: Where): IssueText {
  const checks = claimed.map((c) => c.check)
  if (checks.length === 1) {
    const where = at(pull, promotion, checks[0].rerun)
    return { title: issueTitle(checks[0], where), body: issueBody(checks[0], where) }
  }
  const where = {
    pullRequest: { number: pull.number, url: pull.url },
    sha: pull.headSha,
    ...promotion,
  }
  return { title: togetherTitle(checks, where), body: togetherBody(checks, where) }
}

type Known = { id: number; lastSha: string }

/** Moves the finding to the new commit, unless another pass already did. False when it did. */
async function takeCommit(pass: Pass, known: Known, sha: string): Promise<boolean> {
  const taken = await pass.deps.db
    .update(promotionFinding)
    .set({ lastSha: sha, updatedAt: new Date() })
    .where(and(eq(promotionFinding.id, known.id), eq(promotionFinding.lastSha, known.lastSha)))
    .returning({ id: promotionFinding.id })
  return taken.length > 0
}

const giveCommitBack = (pass: Pass, known: Known) =>
  pass.deps.db
    .update(promotionFinding)
    .set({ lastSha: known.lastSha })
    .where(eq(promotionFinding.id, known.id))

async function commentAgain(
  pass: Pass,
  check: FailedCheck,
  where: FailureAt,
  known: Known & { issueNumber: number },
) {
  if (!(await takeCommit(pass, known, where.sha))) return
  try {
    await pass.deps.github.commentOnIssue(
      pass.repo,
      pass.token,
      known.issueNumber,
      recurrenceComment(check, where),
    )
  } catch (error) {
    await giveCommitBack(pass, known)
    throw error
  }
  pass.result.commented.push(`${pass.repo}#${known.issueNumber}`)
}

/**
 * The failure is back after its issue was closed or its fix was integrated: the fix did not hold, so it
 * gets a new issue that links the previous one.
 */
async function fileAgain(
  pass: Pass,
  check: FailedCheck,
  where: FailureAt,
  known: Known,
  previous: IssueLink,
) {
  if (capReached(pass)) return
  if (!(await takeCommit(pass, known, where.sha))) return
  try {
    await openIssue(pass, check, where, known.id, previous)
  } catch (error) {
    // The new issue exists: giving the commit back would open another one on the next pass.
    if (!(error instanceof LinkFailed)) await giveCommitBack(pass, known)
    throw error
  }
}

async function openIssue(
  pass: Pass,
  check: FailedCheck,
  where: FailureAt,
  findingId: number,
  previous?: IssueLink,
) {
  const text = { title: issueTitle(check, where), body: issueBody(check, where, previous) }
  await createAndLink(pass, text, !needsPerson(check.name), [findingId])
}

type IssueText = { title: string; body: string }

/** Opens the issue and points the findings it files at it. */
async function createAndLink(
  pass: Pass,
  text: IssueText,
  forFactory: boolean,
  findingIds: number[],
) {
  const { deps, repo, token } = pass
  if (forFactory) {
    await deps.issues.ensureLabel(repo, token, {
      name: FACTORY_LABEL,
      color: '5319e7',
      description: 'The factory builds this issue',
    })
    await deps.issues.ensureLabel(repo, token, FIRST)
  }
  const issue = await deps.issues.createIssue(repo, token, {
    ...text,
    // A red promotion holds every release of the repository, so its fix goes ahead of the queue.
    labels: forFactory ? [FACTORY_LABEL, FIRST.name] : [],
  })
  pass.opened++
  pass.result.opened.push(issue.url)
  await link(pass, issue, findingIds)
}

/** Points the findings at their issue, again on a failure, since the issue already exists. */
async function link(pass: Pass, issue: IssueLink, findingIds: number[]) {
  for (let attempt = 1; ; attempt++) {
    try {
      await pass.deps.db
        .update(promotionFinding)
        .set({ issueNumber: issue.number, issueUrl: issue.url, updatedAt: new Date() })
        .where(inArray(promotionFinding.id, findingIds))
      return
    } catch (error) {
      if (attempt < LINK_ATTEMPTS) continue
      const why = error instanceof Error ? error.message : String(error)
      throw new LinkFailed(`opened ${issue.url} but could not record it on its finding: ${why}`)
    }
  }
}
