import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { SAMPLE_RUN, sampleAt, sampleLength, type SampleRun } from '../../shared/sample-run'
import { TASK_STAGES } from '../db/schema'

import { redactSecrets } from './transcript'

/** Every string in the recording, wherever it sits. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

const stages = (run: SampleRun) => run.steps.map((s) => s.stage)

describe('the recorded sample run (#1107)', () => {
  it('holds only stages transitions.ts still has', () => {
    // transitions.ts declares its table over TASK_STAGES: a stage dropped there fails here.
    const known: readonly string[] = TASK_STAGES
    expect(stages(SAMPLE_RUN).filter((stage) => !known.includes(stage))).toEqual([])
  })

  it('goes from intake to released through the plan, the checks, the review and the pull request', () => {
    const recorded = stages(SAMPLE_RUN)
    expect(recorded[0]).toBe('intake')
    expect(recorded.at(-1)).toBe('released')
    for (const stage of [
      'sandbox',
      'plan',
      'build',
      'push',
      'verify',
      'review',
      'merge',
      'pr',
      'done',
    ])
      expect(recorded).toContain(stage)
    // The stages of a successful run come in the order TASK_STAGES lists them, apart from a rework going back.
    const firstSeen = [...new Set(recorded)]
    const order = firstSeen.map((stage) => TASK_STAGES.indexOf(stage))
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('records its steps in time order', () => {
    const times = SAMPLE_RUN.steps.map((s) => Date.parse(s.at))
    expect(times.every((t) => Number.isFinite(t))).toBe(true)
    expect(times).toEqual([...times].sort((a, b) => a - b))
  })

  it('keeps the plan, the checks, an approving review, the pull request and the release', () => {
    expect(SAMPLE_RUN.plan.files.length).toBeGreaterThan(0)
    expect(SAMPLE_RUN.checks.length).toBeGreaterThan(0)
    expect(SAMPLE_RUN.verifications.length).toBeGreaterThan(0)
    expect(SAMPLE_RUN.reviews.at(-1)?.verdict).toBe('approve')
    expect(SAMPLE_RUN.pullRequestUrl).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/)
    expect(SAMPLE_RUN.deliveries.map((d) => d.kind)).toContain('release')
  })

  it('is redacted like every stored step', () => {
    for (const text of strings(SAMPLE_RUN)) expect(redactSecrets(text)).toBe(text)
  })

  it('quotes no code and links only to the public repository it comes from', () => {
    const texts = strings(SAMPLE_RUN)
    expect(texts.filter((text) => /```|\bimport\s|=>|\bfunction\b|[{};]\s*$/m.test(text))).toEqual(
      [],
    )
    const links = texts.filter((text) => text.startsWith('http'))
    expect(links.length).toBeGreaterThan(0)
    for (const link of links)
      expect(link.startsWith(`https://github.com/${SAMPLE_RUN.provenance.repository}/`)).toBe(true)
  })

  it('says where it comes from and what was written from that source', () => {
    expect(SAMPLE_RUN.provenance.repository).toBe(SAMPLE_RUN.task.repository)
    expect(SAMPLE_RUN.provenance.source).not.toBe('')
    expect(SAMPLE_RUN.provenance.reconstructed).not.toBe('')
  })
})

describe('sampleAt', () => {
  it('shows one more stage at each step, in the recorded order', () => {
    for (let step = 0; step < sampleLength(); step++) {
      const view = sampleAt(step)
      expect(view.timeline.map((e) => e.stage)).toEqual(stages(SAMPLE_RUN).slice(0, step + 1))
      expect(view.stage).toBe(SAMPLE_RUN.steps[step]!.stage)
      expect(view.last).toBe(step === sampleLength() - 1)
    }
  })

  it('reveals the plan, the checks, the reviews and the pull request only once the run had them', () => {
    const at = (stage: string) => stages(SAMPLE_RUN).indexOf(stage as never)
    expect(sampleAt(at('sandbox')).plans).toEqual([])
    expect(sampleAt(at('plan')).plans).toHaveLength(1)
    expect(sampleAt(at('push')).evidence).toEqual([])
    expect(sampleAt(at('verify')).evidence.length).toBe(SAMPLE_RUN.checks.length)
    expect(sampleAt(at('verify')).reviews).toEqual([])
    expect(sampleAt(at('review')).reviews.map((r) => r.verdict)).toEqual(['changes'])
    expect(sampleAt(at('merge')).pullRequestUrl).toBeNull()
    expect(sampleAt(at('pr')).pullRequestUrl).toBe(SAMPLE_RUN.pullRequestUrl)
    expect(sampleAt(at('done')).release).toBeNull()
    const end = sampleAt(sampleLength() - 1)
    expect(end.reviews.at(-1)?.verdict).toBe('approve')
    expect(end.release?.tag).toBe(SAMPLE_RUN.deliveries.find((d) => d.kind === 'release')?.tag)
    expect(end.deliveries).toHaveLength(SAMPLE_RUN.deliveries.length)
  })

  it('stays within the recording', () => {
    expect(sampleAt(-3).step).toBe(0)
    expect(sampleAt(999).step).toBe(sampleLength() - 1)
  })
})

describe('the replay boundary', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

  it('reads only the recording: no server module, no request, no live resource', () => {
    for (const file of ['../../shared/sample-run.ts', '../../app/sample/page.tsx']) {
      const text = source(file)
      expect(text).not.toMatch(/from '[./]*server\//)
      expect(text).not.toMatch(
        /\bfetch\(|loopZeroFetch|useResource|useTranscript|lib\/api'|lib\/live'/,
      )
    }
  })
})
