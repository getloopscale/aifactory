import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getStorageManager } from '@getloopscale/loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'
import { dogfoodFinding, dogfoodJourney, dogfoodRound } from '../db/schema'

import { endJourney, startRound } from './apply'
import type { Journey } from './journeys'
import { runRound, type AgentRun, type RoundDeps } from './runner'

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query(
    'truncate table dogfood_finding, dogfood_journey, dogfood_round, failure_signature restart identity cascade',
  )
})
afterAll(() => getStorageManager().dispose())

const JOURNEYS: Journey[] = [
  { key: 'release', title: 'Release', steps: ['Ask for a release.'], oracle: 'A tag appears.' },
  { key: 'send-work-back', title: 'Send back', steps: ['Ask.'], oracle: 'It runs again.' },
]
const PASSED = '{"passed":true,"observed":"As the oracle says."}'
const NOTHING = '{"findings":[]}'
const SEEN = {
  title: 'The tag is missing',
  severity: 'high',
  steps: '1. Ask for a release.',
  expected: 'A tag appears.',
  actual: 'No tag appears.',
}

async function round(mode: 'trial' | 'auto' = 'auto') {
  const release = { tag: 'v1.0.0', sha: 'sha-1', at: new Date() }
  const decision = { action: 'start' as const, release, skipped: [] }
  return (await startRound(getDb(), 'o/factory', mode, decision, JOURNEYS))!.id
}

/** Deps whose agent answers by the label of the pass, and a GitHub that opens issues from #100. */
function deps(answers: Record<string, AgentRun | string>) {
  const passes: string[] = []
  const opened: string[] = []
  const round: RoundDeps = {
    db: getDb(),
    staging: { url: 'https://staging.example', repositories: ['o/playground'] },
    journeys: JOURNEYS,
    agent: async (_prompt, label) => {
      passes.push(label)
      const answer = answers[label] ?? answers[label.split(':')[0]] ?? PASSED
      return typeof answer === 'string' ? { ok: true, answer } : answer
    },
    issueClosed: async () => false,
    ensureLabels: async () => {},
    openIssue: async (_repo, issue) => {
      opened.push(issue.title)
      return { number: 99 + opened.length, url: 'https://example' }
    },
    comment: async () => {},
    reopenIssue: async () => {},
  }
  return { round, passes, opened }
}

const journeys = async () =>
  (await getDb().select().from(dogfoodJourney).orderBy(dogfoodJourney.id)).map((j) => [
    j.journey,
    j.state,
  ])
const findings = async () =>
  (await getDb().select().from(dogfoodFinding).orderBy(dogfoodFinding.id)).map((f) => [
    f.source,
    f.title,
    f.state,
  ])

describe('running a dogfooding round', () => {
  it('passes when every journey passed and the explorer saw nothing', async () => {
    const id = await round()
    const { round: d, passes, opened } = deps({ explorer: NOTHING })

    expect((await runRound(d, id)).state).toBe('passed')

    expect(passes).toEqual(['journey:release', 'journey:send-work-back', 'explorer'])
    expect(await journeys()).toEqual([
      ['release', 'passed'],
      ['send-work-back', 'passed'],
    ])
    expect(opened).toEqual([])
  })

  it('files a finding only after a second agent reproduced it', async () => {
    const id = await round()
    const {
      round: d,
      passes,
      opened,
    } = deps({
      'journey:release': JSON.stringify({ passed: false, observed: 'No tag.', findings: [SEEN] }),
      explorer: NOTHING,
      reproduce: '{"reproduced":true,"observed":"Same: no tag."}',
    })

    const settled = await runRound(d, id)

    expect(settled).toMatchObject({ state: 'found', filed: 1 })
    expect(passes.at(-1)).toBe('reproduce:1')
    expect(opened).toEqual(['release: The tag is missing'])
    const [row] = await getDb().select().from(dogfoodFinding)
    expect(row.evidence).toEqual([{ kind: 'second_pass', observed: 'Same: no tag.' }])
  })

  it('files nothing for a finding the second agent did not see', async () => {
    const id = await round()
    const { round: d, opened } = deps({
      explorer: JSON.stringify({ findings: [{ ...SEEN, title: 'A flicker' }] }),
      reproduce: '{"reproduced":false,"observed":"It looked fine."}',
    })

    expect((await runRound(d, id)).state).toBe('passed')
    expect(await findings()).toEqual([['explorer', 'A flicker', 'not_reproduced']])
    expect(opened).toEqual([])
  })

  it('makes a finding of a failed journey whose agent named none', async () => {
    const id = await round()
    const { round: d } = deps({
      'journey:release': '{"passed":false,"observed":"The page stayed empty."}',
      explorer: NOTHING,
      reproduce: '{"reproduced":true,"observed":"Empty here too."}',
    })

    await runRound(d, id)

    const [row] = await getDb().select().from(dogfoodFinding)
    expect(row).toMatchObject({
      source: 'release',
      title: 'Release: the journey did not end as it must',
      expected: 'A tag appears.',
      actual: 'The page stayed empty.',
      state: 'filed',
    })
  })

  it('leaves a journey unknown when its agent did not answer, and the round incomplete', async () => {
    const id = await round()
    const { round: d } = deps({
      'journey:release': { ok: false, reason: 'the sandbox timed out' },
      'journey:send-work-back': 'I think it worked.',
      explorer: NOTHING,
    })

    expect((await runRound(d, id)).state).toBe('incomplete')

    expect(await journeys()).toEqual([
      ['release', 'unknown'],
      ['send-work-back', 'unknown'],
    ])
    const [row] = await getDb().select().from(dogfoodJourney)
    expect(row.observed).toBe('The agent did not finish: the sandbox timed out')
  })

  it('does not count a second agent that did not answer as a reproduction', async () => {
    const id = await round()
    const { round: d, opened } = deps({
      explorer: JSON.stringify({ findings: [SEEN] }),
      reproduce: { ok: false, reason: 'quota' },
    })

    await runRound(d, id)

    expect(await findings()).toEqual([['explorer', 'The tag is missing', 'not_reproduced']])
    expect(opened).toEqual([])
  })

  it('goes on from where a stopped run left off, without running an ended journey again', async () => {
    const id = await round()
    await endJourney(getDb(), id, 'release', { passed: true, observed: 'ok' })
    const { round: d, passes } = deps({ explorer: NOTHING })

    await runRound(d, id)

    expect(passes).toEqual(['journey:send-work-back', 'explorer'])
  })

  it('refuses a round that already ended', async () => {
    const id = await round()
    await getDb().update(dogfoodRound).set({ state: 'passed', endedAt: new Date() })
    const { round: d, passes } = deps({})

    await expect(runRound(d, id)).rejects.toThrow('already ended as passed')
    expect(passes).toEqual([])
  })

  it('holds what it reproduced in trial and opens no issue', async () => {
    const id = await round('trial')
    const { round: d, opened } = deps({
      explorer: JSON.stringify({ findings: [SEEN] }),
      reproduce: '{"reproduced":true,"observed":"Same."}',
    })

    expect(await runRound(d, id)).toMatchObject({ state: 'found', held: 1, filed: 0 })
    expect(opened).toEqual([])
  })
})
