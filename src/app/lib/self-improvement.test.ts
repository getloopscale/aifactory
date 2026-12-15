import { describe, expect, it } from 'vitest'

import type { ScorerRateView } from '../../shared/panel'

import {
  daysOf,
  labelTone,
  passTime,
  percent,
  smallMoney,
  totalsOf,
  trendPoints,
} from './self-improvement'

const rate = (over: Partial<ScorerRateView>): ScorerRateView => ({
  scorer: 'efficiency',
  title: 'Efficiency',
  role: 'builder',
  judged: 0,
  passed: 0,
  failed: 0,
  unclear: 0,
  waiting: 0,
  costUsd: 0,
  labels: [],
  days: [],
  ...over,
})

describe('percent', () => {
  it('is a whole percentage, and nothing when none was judged', () => {
    expect(percent(6, 8)).toBe('75%')
    expect(percent(0, 3)).toBe('0%')
    expect(percent(0, 0)).toBeUndefined()
  })
})

describe('smallMoney', () => {
  it('keeps three decimals under a dollar and two from a dollar on', () => {
    expect(smallMoney(0)).toBe('$0')
    expect(smallMoney(0.0014)).toBe('$0.001')
    expect(smallMoney(0.999)).toBe('$0.999')
    expect(smallMoney(1)).toBe('$1.00')
    expect(smallMoney(12.345)).toBe('$12.35')
  })
})

describe('passTime', () => {
  it('says seconds, then minutes and seconds, then hours and minutes', () => {
    expect(passTime(14_400)).toBe('14s')
    expect(passTime(59_400)).toBe('59s')
    expect(passTime(60_000)).toBe('1m 0s')
    expect(passTime(88_000)).toBe('1m 28s')
    expect(passTime(3_599_000)).toBe('59m 59s')
    expect(passTime(3_600_000)).toBe('1h 0m')
    expect(passTime(7_500_000)).toBe('2h 5m')
  })
})

describe('labelTone', () => {
  it('colours a label by its score against the passing score', () => {
    expect(labelTone({ score: 1, judged: true }, 0.5)).toBe('success')
    expect(labelTone({ score: 0.75, judged: true }, 0.5)).toBe('info')
    expect(labelTone({ score: 0.5, judged: true }, 0.5)).toBe('info')
    expect(labelTone({ score: 0.25, judged: true }, 0.5)).toBe('warning')
    expect(labelTone({ score: 0, judged: true }, 0.5)).toBe('destructive')
  })

  it('leaves a label the judge could not tell without a colour, whatever its score', () => {
    expect(labelTone({ score: 1, judged: false }, 0.5)).toBe('neutral')
    expect(labelTone({ score: 0, judged: false }, 0.5)).toBe('neutral')
  })
})

describe('totalsOf', () => {
  it('adds the rows up', () => {
    expect(
      totalsOf([
        rate({ judged: 8, passed: 6, failed: 2, unclear: 1, waiting: 2, costUsd: 0.5 }),
        rate({ judged: 3, passed: 3, failed: 0, unclear: 2, waiting: 0, costUsd: 0.25 }),
      ]),
    ).toEqual({ judged: 11, passed: 9, failed: 2, unclear: 3, waiting: 2, costUsd: 0.75 })
  })

  it('is all zeros for no row', () => {
    expect(totalsOf([])).toEqual({
      judged: 0,
      passed: 0,
      failed: 0,
      unclear: 0,
      waiting: 0,
      costUsd: 0,
    })
  })
})

describe('daysOf', () => {
  it('adds the rows day by day', () => {
    expect(
      daysOf([
        rate({
          days: [
            { day: '2026-11-29', judged: 2, passed: 1 },
            { day: '2026-11-30', judged: 0, passed: 0 },
          ],
        }),
        rate({
          days: [
            { day: '2026-11-29', judged: 1, passed: 1 },
            { day: '2026-11-30', judged: 4, passed: 3 },
          ],
        }),
      ]),
    ).toEqual([
      { day: '2026-11-29', judged: 3, passed: 2 },
      { day: '2026-11-30', judged: 4, passed: 3 },
    ])
  })

  it('is empty for no row', () => {
    expect(daysOf([])).toEqual([])
  })
})

describe('trendPoints', () => {
  it('spreads the days over the width and puts a full pass rate at the top', () => {
    expect(
      trendPoints(
        [
          { day: 'a', judged: 2, passed: 2 },
          { day: 'b', judged: 4, passed: 1 },
          { day: 'c', judged: 1, passed: 0 },
        ],
        100,
        20,
      ).map((p) => [p.day, p.x, p.y]),
    ).toEqual([
      ['a', 0, 0],
      ['b', 50, 15],
      ['c', 100, 20],
    ])
  })

  it('has no point for a day with nothing judged, and keeps the place of the others', () => {
    expect(
      trendPoints(
        [
          { day: 'a', judged: 0, passed: 0 },
          { day: 'b', judged: 1, passed: 1 },
        ],
        100,
        20,
      ).map((p) => [p.day, p.x]),
    ).toEqual([['b', 100]])
  })

  it('puts the only day at the start', () => {
    expect(trendPoints([{ day: 'a', judged: 1, passed: 1 }], 100, 20)).toMatchObject([
      { x: 0, y: 0 },
    ])
  })
})
