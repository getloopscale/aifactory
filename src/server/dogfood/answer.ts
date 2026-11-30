import { jsonObjects } from '../factory/review'

import { SEVERITIES, type Severity } from './decide'

/** Reads what a dogfooding agent ended with. Pure: an answer that is not the JSON asked for is no answer. */

const TITLE_MAX = 120
const TEXT_MAX = 3_000

export type SeenFinding = {
  title: string
  severity: Severity
  steps: string
  expected: string
  actual: string
}

export type JourneyAnswer = { passed: boolean; observed: string; findings: SeenFinding[] }
export type ReproductionAnswer = { reproduced: boolean; observed: string }

const text = (value: unknown, max = TEXT_MAX) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** The last JSON object of the answer that `read` accepts, as in a plan. */
function last<T>(answer: string, read: (parsed: Record<string, unknown>) => T | undefined) {
  for (const candidate of jsonObjects(answer).reverse()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
    const value = read(parsed as Record<string, unknown>)
    if (value !== undefined) return value
  }
  return undefined
}

/** One finding, or nothing when it lacks a title, what was expected or what was seen. */
function finding(value: unknown): SeenFinding | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const title = text(raw.title, TITLE_MAX)
  const expected = text(raw.expected)
  const actual = text(raw.actual)
  if (title === '' || expected === '' || actual === '') return undefined
  const severity = SEVERITIES.find((s) => s === raw.severity) ?? 'medium'
  return { title, severity, steps: text(raw.steps), expected, actual }
}

const findings = (value: unknown): SeenFinding[] =>
  Array.isArray(value) ? value.flatMap((item) => finding(item) ?? []) : []

/** `{"passed":bool,"observed":"...","findings":[...]}`: what an agent saw of a journey against its oracle. */
export function parseJourney(answer: string): JourneyAnswer | undefined {
  return last(answer, (parsed) => {
    const observed = text(parsed.observed)
    if (typeof parsed.passed !== 'boolean' || observed === '') return undefined
    return { passed: parsed.passed, observed, findings: findings(parsed.findings) }
  })
}

/** `{"findings":[...]}`: what an agent that explored on its own saw go wrong, which may be nothing. */
export function parseExploration(answer: string): SeenFinding[] | undefined {
  return last(answer, (parsed) =>
    Array.isArray(parsed.findings) ? findings(parsed.findings) : undefined,
  )
}

/** `{"reproduced":bool,"observed":"..."}`: the second agent's verdict over one finding. */
export function parseReproduction(answer: string): ReproductionAnswer | undefined {
  return last(answer, (parsed) => {
    const observed = text(parsed.observed)
    if (typeof parsed.reproduced !== 'boolean' || observed === '') return undefined
    return { reproduced: parsed.reproduced, observed }
  })
}
