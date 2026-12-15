import type { ChangePlanView, DeliveryView, EvidenceView, ReviewView, Stage } from './panel'
import recording from './sample-run.json'

/**
 * One recorded run of a real task, from `intake` to `released`, that the panel replays on an install that cannot
 * run one yet (#1107). It holds only what the public record of that run keeps, each step naming where it is
 * read from, and nothing written for the replay. It is data only: replaying it asks nothing of an agent, a sandbox,
 * GitHub or the database.
 */
export type SampleRun = {
  provenance: { repository: string; issue: string; pullRequest: string; source: string }
  task: { repository: string; issueNumber: number; title: string }
  /**
   * The stages the task entered, in the order it entered them; a stage may come back (a rework). `at` is null for a
   * stage the public record does not date, and `source` says where the step is read from.
   */
  steps: {
    stage: Stage
    at: string | null
    detail: Record<string, unknown> | null
    source: string
  }[]
  /** Each part below names the step (an index into `steps`) at which the run had it. */
  plan: Omit<ChangePlanView, 'id' | 'at'> & { step: number }
  checks: {
    step: number
    sha: string
    runs: { name: string; command: string; durationMs: number }[]
  }
  reviews: (Omit<ReviewView, 'id' | 'at'> & { step: number })[]
  deliveries: (Omit<DeliveryView, 'id'> & { step: number })[]
  pullRequestUrl: string
}

export const SAMPLE_RUN = recording as SampleRun

/** One stage of the replay as the page lists it. */
export type SampleStep = {
  id: number
  stage: Stage
  at: string | null
  detail: Record<string, unknown> | null
  source: string
}

/** What the task's page shows at one step of the replay: what the run had by that step. */
export type SampleSnapshot = {
  /** The index of the step shown, from 0. */
  step: number
  stage: Stage
  last: boolean
  steps: SampleStep[]
  plans: ChangePlanView[]
  evidence: EvidenceView[]
  reviews: ReviewView[]
  deliveries: DeliveryView[]
  pullRequestUrl: string | null
  release: { tag: string; url: string } | null
}

/** The views carry a time; a part the public record does not date gets none, never one made up. */
const UNDATED = ''

function evidenceOf(run: SampleRun): EvidenceView[] {
  return run.checks.runs.map((c, i) => ({
    id: i + 1,
    name: c.name,
    command: c.command,
    sha: run.checks.sha,
    passed: true,
    exitCode: 0,
    timedOut: false,
    durationMs: c.durationMs,
    output: '',
    omitted: [],
    artifacts: [],
    at: UNDATED,
  }))
}

/** How many steps the replay has: one per stage the task entered. */
export const sampleLength = (run: SampleRun = SAMPLE_RUN) => run.steps.length

/** The task as it stood at its `step`-th stage: the stages it had entered, and the parts recorded by then. */
export function sampleAt(step: number, run: SampleRun = SAMPLE_RUN): SampleSnapshot {
  const at = Math.max(0, Math.min(step, run.steps.length - 1))
  const had = (part: { step: number }) => part.step <= at
  const entered = run.steps.slice(0, at + 1)
  const reached = (stage: Stage) => entered.some((s) => s.stage === stage)
  const release = run.deliveries.find((d) => d.kind === 'release')
  const { step: planStep, ...plan } = run.plan
  return {
    step: at,
    stage: run.steps[at]!.stage,
    last: at === run.steps.length - 1,
    steps: entered.map((s, i) => ({ id: i + 1, ...s })),
    plans: planStep <= at ? [{ id: 1, at: UNDATED, ...plan }] : [],
    evidence: had(run.checks) ? evidenceOf(run) : [],
    reviews: run.reviews
      .filter(had)
      .map(({ step: _, ...r }, i) => ({ id: i + 1, at: UNDATED, ...r })),
    deliveries: run.deliveries.filter(had).map(({ step: _, ...d }, i) => ({ id: i + 1, ...d })),
    pullRequestUrl: reached('pr') ? run.pullRequestUrl : null,
    release: release && had(release) ? { tag: release.tag, url: release.url } : null,
  }
}
