import type {
  ChangePlanView,
  DeliveryView,
  EvidenceView,
  ReviewView,
  Stage,
  TimelineEvent,
} from './panel'
import recording from './sample-run.json'

/**
 * One recorded run of a real task, from `intake` to `released`, that the panel replays on an install that cannot
 * run one yet (#1107). It is data only: replaying it asks nothing of an agent, a sandbox, GitHub or the database.
 */
export type SampleRun = {
  /** Where the run comes from, and which of its parts were written from that source rather than stored rows. */
  provenance: {
    repository: string
    issue: string
    pullRequest: string
    source: string
    reconstructed: string
  }
  task: { repository: string; issueNumber: number; title: string }
  /** The stages the task entered, in the order it entered them. A stage may come back (a rework). */
  steps: { stage: Stage; at: string; detail: Record<string, unknown> | null }[]
  plan: Omit<ChangePlanView, 'id'>
  /** The checks the repository runs on every commit the builder pushes. */
  checks: { name: string; command: string; durationMs: number }[]
  /** Each round of checks: the commit they ran on, and when they ended. */
  verifications: { sha: string; at: string }[]
  reviews: Omit<ReviewView, 'id'>[]
  deliveries: Omit<DeliveryView, 'id'>[]
  pullRequestUrl: string
}

export const SAMPLE_RUN = recording as SampleRun

/** What the task's page shows at one step of the replay: what the run had recorded by the time it left that stage. */
export type SampleSnapshot = {
  /** The index of the step shown, from 0. */
  step: number
  stage: Stage
  last: boolean
  timeline: TimelineEvent[]
  plans: ChangePlanView[]
  evidence: EvidenceView[]
  reviews: ReviewView[]
  deliveries: DeliveryView[]
  pullRequestUrl: string | null
  headSha: string | null
  release: { tag: string; url: string } | null
}

const before = (at: string, end: number) => Date.parse(at) < end

/** The checks of every round that ended before `end`, one row per check and commit. */
function evidenceUntil(run: SampleRun, end: number): EvidenceView[] {
  return run.verifications
    .filter((v) => before(v.at, end))
    .flatMap((v, round) =>
      run.checks.map((c, i) => ({
        id: round * run.checks.length + i + 1,
        name: c.name,
        command: c.command,
        sha: v.sha,
        passed: true,
        exitCode: 0,
        timedOut: false,
        durationMs: c.durationMs,
        output: '',
        omitted: [],
        artifacts: [],
        at: v.at,
      })),
    )
}

/** How many steps the replay has: one per stage the task entered. */
export const sampleLength = (run: SampleRun = SAMPLE_RUN) => run.steps.length

/**
 * The task as it stood while it was in its `step`-th stage: the stages it had entered, and the plan, checks,
 * reviews and deliveries recorded before it entered the next one. The last step shows everything.
 */
export function sampleAt(step: number, run: SampleRun = SAMPLE_RUN): SampleSnapshot {
  const at = Math.max(0, Math.min(step, run.steps.length - 1))
  const last = at === run.steps.length - 1
  const end = last ? Infinity : Date.parse(run.steps[at + 1]!.at)
  const entered = run.steps.slice(0, at + 1)
  const reached = (stage: Stage) => entered.some((s) => s.stage === stage)
  const evidence = evidenceUntil(run, end)
  const release = run.deliveries.find((d) => d.kind === 'release')
  return {
    step: at,
    stage: run.steps[at]!.stage,
    last,
    timeline: entered.map((s, i) => ({ id: i + 1, stage: s.stage, at: s.at, detail: s.detail })),
    plans: before(run.plan.at, end) ? [{ id: 1, ...run.plan }] : [],
    evidence,
    reviews: run.reviews.filter((r) => before(r.at, end)).map((r, i) => ({ id: i + 1, ...r })),
    deliveries: run.deliveries
      .filter((d) => before(d.at, end))
      .map((d, i) => ({ id: i + 1, ...d })),
    pullRequestUrl: reached('pr') ? run.pullRequestUrl : null,
    headSha: evidence.at(-1)?.sha ?? null,
    release:
      release && reached('released') && before(release.at, end)
        ? { tag: release.tag, url: release.url }
        : null,
  }
}
