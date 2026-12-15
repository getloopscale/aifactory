import type { ScorerDay, ScorerRateView, ScorerVerdictView } from '../../shared/panel'
import type { Tone } from '../components/ui/Surface'

/** What the self-improvement page works out from the board: pure, so the page only draws. */

/** The share that passed as a whole percentage, or nothing when none was judged. */
export const percent = (passed: number, judged: number): string | undefined =>
  judged === 0 ? undefined : `${Math.round((passed / judged) * 100)}%`

/** What a judge costs is a fraction of a cent, so it gets three decimals where a dollar amount gets two. */
export const smallMoney = (usd: number): string =>
  usd === 0 ? '$0' : usd < 1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`

/** How long a pass ran: seconds under a minute, then minutes and seconds, then hours and minutes. */
export function passTime(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** The colour of a label by what it is worth: the best, a pass, a failure, the worst, or not told. */
export function labelTone(label: { score: number; judged: boolean }, passing: number): Tone {
  if (!label.judged) return 'neutral'
  if (label.score >= 1) return 'success'
  if (label.score >= passing) return 'info'
  return label.score > 0 ? 'warning' : 'destructive'
}

export const RESULT_TONE: Record<ScorerVerdictView['result'], Tone> = {
  passed: 'success',
  failed: 'destructive',
  unclear: 'neutral',
  error: 'warning',
}

export type RateTotals = {
  judged: number
  passed: number
  failed: number
  unclear: number
  waiting: number
  costUsd: number
}

/** Several rows of scorer and role counted as one. */
export const totalsOf = (rates: readonly ScorerRateView[]): RateTotals =>
  rates.reduce(
    (sum, rate) => ({
      judged: sum.judged + rate.judged,
      passed: sum.passed + rate.passed,
      failed: sum.failed + rate.failed,
      unclear: sum.unclear + rate.unclear,
      waiting: sum.waiting + rate.waiting,
      costUsd: sum.costUsd + rate.costUsd,
    }),
    { judged: 0, passed: 0, failed: 0, unclear: 0, waiting: 0, costUsd: 0 },
  )

/** The days of several rows added up, day by day. */
export function daysOf(rates: readonly ScorerRateView[]): ScorerDay[] {
  const [first, ...rest] = rates
  if (!first) return []
  return first.days.map((day, at) => ({
    day: day.day,
    judged: day.judged + rest.reduce((sum, rate) => sum + (rate.days[at]?.judged ?? 0), 0),
    passed: day.passed + rest.reduce((sum, rate) => sum + (rate.days[at]?.passed ?? 0), 0),
  }))
}

export type TrendPoint = { x: number; y: number; day: string; judged: number; passed: number }

/**
 * The days with a verdict as points of a chart `width` by `height`: the day sets `x`, the pass rate sets `y`
 * (all passed at the top). A day with nothing judged has no point, so the line never invents a rate.
 */
export function trendPoints(
  days: readonly ScorerDay[],
  width: number,
  height: number,
): TrendPoint[] {
  const step = days.length > 1 ? width / (days.length - 1) : 0
  return days.flatMap((day, at) =>
    day.judged === 0
      ? []
      : [{ ...day, x: at * step, y: height - (day.passed / day.judged) * height }],
  )
}
