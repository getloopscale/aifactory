import { plain } from '../factory/public-text'
import { redactSecrets } from '../factory/transcript'
import type { NewIssue } from '../github/issues-api'
import { FACTORY_LABEL_SPEC } from '../panel/work'

import type { ScoredRole, Scorer } from './scorers'

/** The issue a group of failed verdicts becomes (#1100). Pure: the same verdicts always write the same issue. */

export const SELF_IMPROVEMENT_LABELS = [
  FACTORY_LABEL_SPEC,
  {
    name: 'self-improvement',
    color: '1d76db',
    description: "A change to the factory's agents that its scorers' verdicts asked for",
  },
  {
    name: 'priority:4',
    color: 'fbca04',
    description: 'The factory takes this after the higher priorities',
  },
]

export type ListedVerdict = {
  id: number
  runId: number
  repository: string
  issueNumber: number
  label: string
  reason: string
  cause: string | null
}

export type Rate = { judged: number; passed: number }

/** Text of a judge as one inert table cell: no secret, nothing live, no cell or line break. */
const cell = (text: string) => plain(redactSecrets(text)).replace(/\|/g, '/').replace(/\s+/g, ' ')

const percent = (rate: Rate) =>
  rate.judged === 0 ? 'none judged' : `${Math.round((rate.passed / rate.judged) * 100)}%`

/**
 * One row per verdict. What a judge wrote about a task of another repository stays in the panel: its words
 * may quote that repository's code, and this issue is on the factory's.
 */
function row(verdict: ListedVerdict, factoryRepository: string): string {
  const own = verdict.repository === factoryRepository
  const task = own ? `#${verdict.issueNumber}` : 'another repository'
  const reason = own ? cell(verdict.reason) : 'kept in the panel'
  const cause = own && verdict.cause ? cell(verdict.cause) : ''
  return `| ${verdict.id} | ${task} | \`${verdict.label}\` | ${reason} | ${cause} |`
}

export function proposalIssue(input: {
  scorer: Scorer
  role: ScoredRole
  verdicts: readonly ListedVerdict[]
  rate: Rate
  factoryRepository: string
}): NewIssue {
  const { scorer, role, verdicts, rate, factoryRepository } = input
  const quality = scorer.title.toLowerCase()
  const body = [
    `The factory's scorers judge a sample of finished agent passes. On ${quality}, ${verdicts.length} passes of the \`${role}\` failed and no proposal covers them yet. Of the ${rate.judged} passes of the \`${role}\` judged on ${quality} in the last 30 days, ${rate.passed} passed (${percent(rate)}).`,
    '',
    '## What to change',
    '',
    `Find what in the instructions of the \`${role}\` explains the failures below, and change that. The instructions are under \`src/server/agents/prompts/\` and in \`src/shared/personas.ts\`. Make the smallest change that addresses the most verdicts. Add no rule that only repeats one the instructions already have.`,
    '',
    'A change there is agent configuration: the factory hands the work over as a draft pull request, and the owner runs `pnpm evals:check` before merging it.',
    '',
    '## Failed verdicts',
    '',
    '| Verdict | Task | Label | What the judge saw | Likely cause |',
    '| --- | --- | --- | --- | --- |',
    ...verdicts.map((verdict) => row(verdict, factoryRepository)),
    '',
    'Every verdict, with its pass, is on the Self-improvement page of the panel.',
    '',
    '## Acceptance criteria',
    '',
    '- The pull request body has a `Regressions addressed` section that names each verdict above the change addresses, by its number, with the instruction that addresses it.',
    '- A verdict the change does not address is named under `Not addressed`, with the reason.',
    '- No instruction is changed that none of the verdicts above points to.',
  ].join('\n')
  return {
    title: `Self-improvement: ${quality} of the ${role} (${verdicts.length} failed verdicts)`,
    body,
    labels: SELF_IMPROVEMENT_LABELS.map((label) => label.name),
  }
}
