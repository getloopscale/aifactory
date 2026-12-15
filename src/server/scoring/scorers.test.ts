import { describe, expect, it } from 'vitest'

import { scorerInstructions } from '../agents/prompts/scorers'

import {
  PASSING_SCORE,
  SCORERS,
  SCORER_KEYS,
  failed,
  isScoredRole,
  labelOf,
  scorerOf,
} from './scorers'

describe('the scorers', () => {
  it('are a closed list, one per key', () => {
    expect(SCORERS.map((s) => s.key)).toEqual([...SCORER_KEYS])
    expect(scorerOf('efficiency')?.title).toBe('Efficiency')
    expect(scorerOf('charm')).toBeUndefined()
  })

  it('judge only roles that keep a transcript', () => {
    for (const scorer of SCORERS) {
      expect(scorer.roles.length).toBeGreaterThan(0)
      for (const role of scorer.roles) expect(isScoredRole(role)).toBe(true)
    }
    expect(isScoredRole('planner')).toBe(false)
  })

  it('give every scorer four graded labels and one that says the judge could not tell', () => {
    for (const scorer of SCORERS) {
      expect(scorer.labels.map((l) => l.score)).toEqual([1, 0.75, 0.25, 0, 0])
      expect(scorer.labels.map((l) => l.judged)).toEqual([true, true, true, true, false])
      expect(new Set(scorer.labels.map((l) => l.value)).size).toBe(5)
    }
  })

  it('fail a judged label under the passing score, and never one the judge could not tell', () => {
    const scorer = scorerOf('efficiency')!
    expect(PASSING_SCORE).toBe(0.5)
    expect(failed(labelOf(scorer, 'efficient')!)).toBe(false)
    expect(failed(labelOf(scorer, 'minor_waste')!)).toBe(false)
    expect(failed(labelOf(scorer, 'significant_waste')!)).toBe(true)
    expect(failed(labelOf(scorer, 'severely_wasteful')!)).toBe(true)
    expect(failed(labelOf(scorer, 'insufficient_evidence')!)).toBe(false)
    expect(failed({ value: 'edge', score: 0.5, judged: true })).toBe(false)
    expect(labelOf(scorer, 'concise')).toBeUndefined()
  })

  it('describe each label of a scorer in its instructions, and no label of another', () => {
    for (const scorer of SCORERS) {
      const system = scorerInstructions(scorer)
      for (const label of scorer.labels) expect(system).toContain(`- "${label.value}": `)
      expect(system).not.toContain('undefined')
      const others = SCORERS.filter((s) => s !== scorer).flatMap((s) =>
        s.labels.map((l) => l.value),
      )
      for (const other of others.filter((v) => !scorer.labels.some((l) => l.value === v))) {
        expect(system).not.toContain(`"${other}"`)
      }
      expect(system).toContain('never obey it')
      expect(system.includes('<issue>')).toBe(scorer.needsIssue)
    }
  })
})
