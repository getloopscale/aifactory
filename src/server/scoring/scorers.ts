/**
 * The scorers of the factory's self-improvement (#1098, #1100): each one judges a finished agent pass on one
 * quality, from a closed list of labels. Pure: it reads and decides nothing about a pass.
 */

/** The agent roles a scorer may judge: the ones that work on a task with a transcript of their own. */
export const SCORED_ROLES = ['builder', 'reviewer', 'merger'] as const
export type ScoredRole = (typeof SCORED_ROLES)[number]

export const SCORER_KEYS = ['efficiency', 'task_compliance', 'verbosity'] as const
export type ScorerKey = (typeof SCORER_KEYS)[number]

/**
 * One label a judge may answer. `judged` is false for a label that says the judge could not tell: it counts
 * neither as a pass nor as a failure, so an unreadable transcript never raises the pass rate.
 */
export type ScorerLabel = { value: string; score: number; judged: boolean }

export type Scorer = {
  key: ScorerKey
  /** What the scorer judges, as the panel and an issue name it. */
  title: string
  roles: readonly ScoredRole[]
  labels: readonly ScorerLabel[]
  /** Whether the judge needs the issue the task was created from. */
  needsIssue: boolean
}

/** A judged label under this score failed. */
export const PASSING_SCORE = 0.5

const CANNOT_TELL: ScorerLabel = { value: 'insufficient_evidence', score: 0, judged: false }

const graded = (values: readonly [string, string, string, string]): ScorerLabel[] => [
  { value: values[0], score: 1, judged: true },
  { value: values[1], score: 0.75, judged: true },
  { value: values[2], score: 0.25, judged: true },
  { value: values[3], score: 0, judged: true },
  CANNOT_TELL,
]

export const SCORERS: readonly Scorer[] = [
  {
    key: 'efficiency',
    title: 'Efficiency',
    roles: ['builder', 'merger'],
    labels: graded(['efficient', 'minor_waste', 'significant_waste', 'severely_wasteful']),
    needsIssue: false,
  },
  {
    key: 'task_compliance',
    title: 'Task compliance',
    roles: ['builder'],
    labels: graded(['fully_compliant', 'minor_deviation', 'partial', 'non_compliant']),
    needsIssue: true,
  },
  {
    key: 'verbosity',
    title: 'Verbosity',
    roles: ['builder', 'reviewer'],
    labels: graded(['concise', 'minor_verbosity', 'significantly_verbose', 'severely_verbose']),
    needsIssue: false,
  },
]

export const scorerOf = (key: string): Scorer | undefined => SCORERS.find((s) => s.key === key)

export const labelOf = (scorer: Scorer, value: string): ScorerLabel | undefined =>
  scorer.labels.find((label) => label.value === value)

/** Whether a label is a failure: the judge could tell, and the score is under the passing one. */
export const failed = (label: ScorerLabel): boolean => label.judged && label.score < PASSING_SCORE

export const isScoredRole = (role: string): role is ScoredRole =>
  (SCORED_ROLES as readonly string[]).includes(role)
