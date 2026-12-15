import { describe, expect, it } from 'vitest'

import { parseVerdict } from './answer'
import { scorerOf } from './scorers'

const scorer = scorerOf('efficiency')!

describe('parseVerdict', () => {
  it('reads the label, the reason and the cause', () => {
    expect(
      parseVerdict(
        scorer,
        '{"label":"significant_waste","reason":"Read a.ts five times [3][9].","cause":"No rule against it."}',
      ),
    ).toEqual({
      label: { value: 'significant_waste', score: 0.25, judged: true },
      reason: 'Read a.ts five times [3][9].',
      cause: 'No rule against it.',
    })
  })

  it('takes the last object that reads, and an empty cause as none', () => {
    const answer =
      'First {"label":"efficient","reason":"a"} then {"label":"minor_waste","reason":" b ","cause":" "}'
    expect(parseVerdict(scorer, answer)).toEqual({
      label: { value: 'minor_waste', score: 0.75, judged: true },
      reason: 'b',
      cause: null,
    })
  })

  it('refuses a label outside the scorer, a missing reason and what is not JSON', () => {
    expect(parseVerdict(scorer, '{"label":"concise","reason":"x"}')).toBeUndefined()
    expect(parseVerdict(scorer, '{"label":"efficient","reason":""}')).toBeUndefined()
    expect(parseVerdict(scorer, '{"label":"efficient"}')).toBeUndefined()
    expect(parseVerdict(scorer, '{"label":7,"reason":"x"}')).toBeUndefined()
    expect(parseVerdict(scorer, 'It was efficient.')).toBeUndefined()
    expect(parseVerdict(scorer, '{label: efficient}')).toBeUndefined()
  })

  it('falls back to an earlier object when the last one does not read', () => {
    expect(
      parseVerdict(scorer, '{"label":"efficient","reason":"ok"} {"label":"nope","reason":"x"}')
        ?.label.value,
    ).toBe('efficient')
  })

  it('cuts a long reason and a long cause', () => {
    const answer = JSON.stringify({
      label: 'efficient',
      reason: 'r'.repeat(900),
      cause: 'c'.repeat(900),
    })
    const parsed = parseVerdict(scorer, answer)!
    expect(parsed.reason).toHaveLength(600)
    expect(parsed.cause).toHaveLength(300)
  })
})
