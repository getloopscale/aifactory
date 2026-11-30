import type { PassEvent, PassRun, PassTask } from '../trace/spans'

import type { Scorer } from './scorers'

/**
 * What a judge reads of one pass: its numbers, the issue when the scorer needs it, and its steps. Pure. A long
 * pass is shown by its start and its end, with the number of steps left out said in between, so the judge never
 * takes a cut transcript for a short pass.
 */

const STEP_MAX = 700
const HEAD_CHARS = 12_000
const TAIL_CHARS = 28_000
const ISSUE_MAX = 6_000

export type PassIssue = { title: string; body: string }

const cut = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max)} [cut: ${text.length - max} more characters]`

const step = (event: PassEvent) =>
  `[${event.seq}] ${event.kind}${event.tool ? ` ${event.tool}` : ''}: ${cut(event.content, STEP_MAX)}`

/** The steps as lines, whole when they fit and otherwise the first and the last of them. */
export function transcriptOf(events: readonly PassEvent[]): string {
  const lines = events.map(step)
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0)
  if (total <= HEAD_CHARS + TAIL_CHARS) return lines.join('\n')
  const head: string[] = []
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > HEAD_CHARS) break
    head.push(line)
    used += line.length + 1
  }
  const tail: string[] = []
  used = 0
  for (let i = lines.length - 1; i >= head.length; i--) {
    const line = lines[i]!
    if (used + line.length + 1 > TAIL_CHARS) break
    tail.unshift(line)
    used += line.length + 1
  }
  const omitted = lines.length - head.length - tail.length
  return [...head, `[... ${omitted} steps left out here ...]`, ...tail].join('\n')
}

const count = (events: readonly PassEvent[], kind: PassEvent['kind']) =>
  events.filter((event) => event.kind === kind).length

/** How often each tool was called, most called first. */
export function toolCalls(events: readonly PassEvent[]): [string, number][] {
  const calls = new Map<string, number>()
  for (const event of events) {
    if (event.kind !== 'tool_use' || !event.tool) continue
    calls.set(event.tool, (calls.get(event.tool) ?? 0) + 1)
  }
  return [...calls].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

const known = (value: number | string | null, unit = '') =>
  value === null ? 'not recorded' : `${value}${unit}`

/** The numbers of the pass, one per line. */
export function passFacts(run: PassRun, task: PassTask, events: readonly PassEvent[]): string {
  const tools = toolCalls(events)
  return [
    `role: ${run.role}`,
    `repository: ${task.repository}`,
    `agent: ${run.harness}, model ${known(run.model)}, effort ${known(run.effort)}`,
    `attempt of the task: ${run.attempt}`,
    `ended: ${run.ok ? 'ok' : 'with an error'}`,
    `duration: ${Math.round(run.durationMs / 1000)} s`,
    `tokens in: ${known(run.tokensIn)}, tokens out: ${known(run.tokensOut)}`,
    `cost: ${known(run.costUsd === null ? null : run.costUsd.toFixed(2), ' USD')}`,
    `steps: ${events.length} (${count(events, 'message')} messages, ${count(events, 'tool_use')} tool calls, ${count(events, 'error')} errors)`,
    `tool calls: ${tools.length ? tools.map(([tool, n]) => `${tool} ${n}`).join(', ') : 'none'}`,
  ].join('\n')
}

/**
 * A closing tag inside data would end the block it is in, so it is written so that it does not. The judge is
 * told that everything inside a block is data.
 */
const inert = (text: string) => text.replace(/<\/(pass-facts|issue|transcript)>/gi, '<\\/$1>')

/** The message one judge gets for one pass. */
export function judgeMessage(input: {
  scorer: Scorer
  run: PassRun
  task: PassTask
  events: readonly PassEvent[]
  issue?: PassIssue
}): string {
  const { scorer, run, task, events, issue } = input
  const parts = [
    `Scorer: ${scorer.key}`,
    '',
    '<pass-facts>',
    passFacts(run, task, events),
    '</pass-facts>',
  ]
  if (issue) {
    parts.push('', '<issue>', inert(`${issue.title}\n\n${cut(issue.body, ISSUE_MAX)}`), '</issue>')
  }
  parts.push('', '<transcript>', inert(transcriptOf(events)), '</transcript>')
  return parts.join('\n')
}
