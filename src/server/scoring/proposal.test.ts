import { describe, expect, it } from 'vitest'

import { proposalIssue, type ListedVerdict } from './proposal'
import { scorerOf } from './scorers'

const verdict = (over: Partial<ListedVerdict>): ListedVerdict => ({
  id: 1,
  runId: 10,
  repository: 'getloopscale/loopfactory',
  issueNumber: 50,
  label: 'significant_waste',
  reason: 'Read a.ts five times [3].',
  cause: 'No rule against it.',
  ...over,
})

const issue = (verdicts: ListedVerdict[], rate = { judged: 20, passed: 15 }) =>
  proposalIssue({
    scorer: scorerOf('efficiency')!,
    role: 'builder',
    verdicts,
    rate,
    factoryRepository: 'getloopscale/loopfactory',
  })

describe('proposalIssue', () => {
  it('names the scorer, the role, the count and the pass rate, with the three labels', () => {
    const filed = issue([verdict({}), verdict({ id: 2 })])
    expect(filed.title).toBe('Self-improvement: efficiency of the builder (2 failed verdicts)')
    expect(filed.labels).toEqual(['factory', 'self-improvement', 'priority:4'])
    expect(filed.body).toContain('2 passes of the `builder` failed')
    expect(filed.body).toContain(
      'Of the 20 passes of the `builder` judged on efficiency in the last 30 days, 15 passed (75%).',
    )
    expect(filed.body).toContain('`Regressions addressed`')
    expect(filed.body).toContain('pnpm evals:check')
  })

  it('lists a verdict of the factory with what the judge saw', () => {
    expect(issue([verdict({})]).body).toContain(
      '| 1 | #50 | `significant_waste` | Read a.ts five times (3). | No rule against it. |',
    )
  })

  it('keeps what a judge wrote about another repository out of the issue', () => {
    const body = issue([
      verdict({ id: 4, repository: 'o/private', reason: 'secret plan', cause: 'x' }),
    ]).body
    expect(body).toContain(
      '| 4 | another repository | `significant_waste` | kept in the panel |  |',
    )
    expect(body).not.toContain('secret plan')
    expect(body).not.toContain('o/private')
  })

  it("makes the judge's words one inert cell", () => {
    const body = issue([
      verdict({ reason: 'a | b\nsee @paulo and <img src=x> https://x.y', cause: null }),
    ]).body
    const row = body.split('\n').find((line) => line.startsWith('| 1 |'))!
    expect(row.split(' | ')).toHaveLength(5)
    expect(row).not.toContain('<img')
    expect(row).not.toContain('@paulo')
    expect(row).not.toContain('https://')
    expect(row.endsWith('|  |')).toBe(true)
  })

  it('redacts a secret a judge quoted', () => {
    const body = issue([
      verdict({ reason: 'used ghp_abcdefghijklmnopqrstuvwxyz0123456789 in a command' }),
    ]).body
    expect(body).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('says none judged when no verdict was', () => {
    expect(issue([verdict({})], { judged: 0, passed: 0 }).body).toContain('0 passed (none judged)')
  })
})
