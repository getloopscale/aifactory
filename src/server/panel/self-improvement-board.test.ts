import { describe, expect, it } from 'vitest'

import { ratesOf } from './self-improvement-board'

const verdict = (
  scorer: string,
  role: string,
  judged: boolean,
  failed: boolean,
  proposalId: number | null = null,
) => ({
  scorer,
  role,
  judged,
  failed,
  proposalId,
})

describe('ratesOf', () => {
  it('has one row per scorer and role it judges, with zeros where nothing was judged', () => {
    const rates = ratesOf([])
    expect(rates.map((r) => `${r.scorer}:${r.role}`)).toEqual([
      'efficiency:builder',
      'efficiency:merger',
      'task_compliance:builder',
      'verbosity:builder',
      'verbosity:reviewer',
    ])
    expect(rates[0]).toEqual({
      scorer: 'efficiency',
      title: 'Efficiency',
      role: 'builder',
      judged: 0,
      passed: 0,
      failed: 0,
      unclear: 0,
      waiting: 0,
    })
  })

  it('counts what was judged, what the judge could not tell and the failures no proposal covers', () => {
    const [builder, merger] = ratesOf([
      verdict('efficiency', 'builder', true, false),
      verdict('efficiency', 'builder', true, true),
      verdict('efficiency', 'builder', true, true, 3),
      verdict('efficiency', 'builder', false, false),
      verdict('efficiency', 'merger', true, false),
      verdict('verbosity', 'builder', true, true),
    ])
    expect(builder).toMatchObject({ judged: 3, passed: 1, failed: 2, unclear: 1, waiting: 1 })
    expect(merger).toMatchObject({ judged: 1, passed: 1, failed: 0, unclear: 0, waiting: 0 })
  })
})
