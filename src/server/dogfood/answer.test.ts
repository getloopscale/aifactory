import { describe, expect, it } from 'vitest'

import { parseExploration, parseJourney, parseReproduction } from './answer'

const seen = {
  title: 'The tag is missing',
  severity: 'high',
  steps: '1. Ask for a release.',
  expected: 'A tag appears.',
  actual: 'No tag appears.',
}

describe("reading a journey's answer", () => {
  it('reads the verdict, what was seen and the findings', () => {
    const answer = `I went through it.\n${JSON.stringify({ passed: false, observed: 'No tag.', findings: [seen] })}`
    expect(parseJourney(answer)).toEqual({ passed: false, observed: 'No tag.', findings: [seen] })
  })

  it('takes the last object that is an answer', () => {
    const answer = `{"passed":false,"observed":"draft"}\nthen\n{"passed":true,"observed":"final"}\n{"note":1}`
    expect(parseJourney(answer)).toEqual({ passed: true, observed: 'final', findings: [] })
  })

  it.each([
    ['prose', 'It all worked.'],
    ['no verdict', '{"observed":"fine"}'],
    ['a verdict that is not a boolean', '{"passed":"yes","observed":"fine"}'],
    ['nothing seen', '{"passed":true,"observed":"  "}'],
  ])('is no answer for %s', (_name, answer) => {
    expect(parseJourney(answer)).toBeUndefined()
  })

  it('drops a finding without a title, an expectation or what was seen, and keeps the rest', () => {
    const findings = [
      { ...seen, title: '' },
      { ...seen, expected: 3 },
      { ...seen, actual: '' },
      seen,
    ]
    const answer = JSON.stringify({ passed: false, observed: 'x', findings })
    expect(parseJourney(answer)?.findings).toEqual([seen])
  })

  it('reads an unknown severity as medium and cuts a long title', () => {
    const findings = [{ ...seen, severity: 'catastrophic', title: 'a'.repeat(300) }]
    const [finding] = parseJourney(
      JSON.stringify({ passed: false, observed: 'x', findings }),
    )!.findings
    expect(finding.severity).toBe('medium')
    expect(finding.title).toHaveLength(120)
  })
})

describe("reading an explorer's answer", () => {
  it('reads its findings, which may be none', () => {
    expect(parseExploration(JSON.stringify({ findings: [seen] }))).toEqual([seen])
    expect(parseExploration('{"findings":[]}')).toEqual([])
  })

  it('is no answer without a list of findings', () => {
    expect(parseExploration('{"findings":"none"}')).toBeUndefined()
    expect(parseExploration('nothing')).toBeUndefined()
  })
})

describe("reading the second agent's verdict", () => {
  it('reads whether it reproduced the finding and what it saw', () => {
    expect(parseReproduction('{"reproduced":true,"observed":"Same: no tag."}')).toEqual({
      reproduced: true,
      observed: 'Same: no tag.',
    })
  })

  it.each(['{"reproduced":"yes","observed":"x"}', '{"reproduced":true}', 'I could not tell.'])(
    'is no answer for %s',
    (answer) => {
      expect(parseReproduction(answer)).toBeUndefined()
    },
  )
})
