import { describe, expect, it } from 'vitest'

import { readOf, unread } from '../factory/doctor'
import { HELD_FOR_A_PERSON } from '../factory/failure-reasons'

import type { TaskException } from './exceptions'
import type { FailureEvent } from './evolve'
import {
  isHeld,
  mentions,
  recogniseQueue,
  repositoriesWithRepeatedTests,
  testsNamedBy,
  headOf,
  testOf,
  type QueuedTask,
  type RepositoryQueueFacts,
} from './queue-order'

const TEST = 'remPhase reports one fact left out of 501'
/** What a no-change failure records: the checks verdict and the agent's words, on one line. */
const said = (test = TEST) =>
  `the agent made no change to the repository, and the checks did not pass at 1a2b3c4: sdk-memory failed. The agent said: the test "${test}" timed out at 5s`

const failure = (taskId: number, over: Partial<FailureEvent> = {}): FailureEvent => ({
  taskId,
  repository: 'o/sdk',
  issueNumber: taskId,
  stage: 'failed',
  reason: said(),
  at: new Date('2026-11-16T10:00:00Z'),
  ...over,
})

const queued = (taskId: number, body = 'unrelated'): QueuedTask => ({
  taskId,
  jobId: `job-${taskId}`,
  issueNumber: taskId + 1000,
  title: `issue ${taskId}`,
  body,
})

const fixBody = `The test \`${TEST}\` is flaky under load.`

const facts = (over: Partial<RepositoryQueueFacts> = {}): RepositoryQueueFacts => ({
  repository: 'o/sdk',
  failures: [failure(1), failure(2)],
  queue: readOf([queued(5), queued(6), queued(7, fixBody)]),
  ...over,
})

describe('the tests an issue names', () => {
  it('are its code spans, quoted texts and runner failure lines, with numbers replaced', () => {
    const body = `see \`${TEST}\`, "another long test name 7"\nFAIL  pkg > third test of many 9`
    expect(testsNamedBy({ title: 't', body })).toEqual([
      'remphase reports one fact left out of 501',
      'another long test name 7',
      'third test of many 9',
    ])
  })
  it('leave out what is not a test name: one word, or something short', () => {
    expect(testsNamedBy({ title: 't', body: 'run `pnpm test` and `sdk-memory`' })).toEqual([])
  })
})

describe('the head of a prioritise decision', () => {
  it('names the job of the fix, so a retried fix is a new head', () => {
    expect(headOf('a long test name', 'j1')).not.toBe(headOf('a long test name', 'j2'))
  })
  it('gives back the test it names, and leaves a head without a job as it is', () => {
    expect(testOf(headOf('reports one fact (left) out of 501', 'a-b'))).toBe(
      'reports one fact (left) out of 501',
    )
    expect(testOf('another test of 7 words')).toBe('another test of 7 words')
  })
})

describe('a test that failed on several tasks of a repository', () => {
  it('puts the task that carries it ahead of the queue, reading it from the recorded failure', () => {
    expect(recogniseQueue(facts())).toMatchObject({
      kind: 'queue_blocked',
      taskId: 7,
      head: 'remphase reports one fact left out of 501 (job job-7)',
    })
  })
  it('is nothing on one task, or on the same task twice', () => {
    expect(recogniseQueue(facts({ failures: [failure(1)] }))).toBeUndefined()
    expect(recogniseQueue(facts({ failures: [failure(1), failure(1)] }))).toBeUndefined()
  })
  it('is nothing for a designed wait', () => {
    const waiting = (id: number) => failure(id, { reason: `blocked by #4: ${TEST}` })
    expect(recogniseQueue(facts({ failures: [waiting(1), waiting(2)] }))).toBeUndefined()
  })
  it('is nothing for approved work handed over for an evaluation, whose reason names a command', () => {
    const held = (id: number) =>
      failure(id, {
        stage: 'handoff',
        reason: `${HELD_FOR_A_PERSON}: run \`pnpm evals:check\` against the recorded baseline for the agent configuration (src/server/factory/file-${id}.ts); then merge the pull request yourself, and the factory takes it to the release`,
      })
    const naming = queued(
      7,
      'The owner runs `pnpm evals:check` before a change to the agents is merged.',
    )
    expect(
      recogniseQueue(facts({ failures: [held(1), held(2)], queue: readOf([queued(5), naming]) })),
    ).toBeUndefined()
  })
  it('holds the others even when the fix is already first', () => {
    expect(recogniseQueue(facts({ queue: readOf([queued(7, fixBody), queued(5)]) }))).toMatchObject(
      { kind: 'queue_blocked', taskId: 7 },
    )
  })
  it('reads a test named in plain prose in the failure reasons', () => {
    const prose = (id: number) => failure(id, { reason: `test ${TEST} timed out at 5s` })
    expect(recogniseQueue(facts({ failures: [prose(1), prose(2)] }))).toMatchObject({
      kind: 'queue_blocked',
      taskId: 7,
    })
  })
  it('recognises a fix that writes the test name in plain text', () => {
    const plain = queued(7, `${TEST} is flaky under load.`)
    expect(recogniseQueue(facts({ queue: readOf([queued(5), plain]) }))).toMatchObject({
      taskId: 7,
    })
  })
  it('holds the failed tasks even when the fix is alone in the queue', () => {
    expect(recogniseQueue(facts({ queue: readOf([queued(7, fixBody)]) }))).toMatchObject({
      kind: 'queue_blocked',
      taskId: 7,
    })
  })
  it('is nothing when failures quote the same text under different signatures', () => {
    const odd = (id: number, line: string) =>
      failure(id, { reason: `${line}\nthe test "${TEST}" came up` })
    expect(
      recogniseQueue(facts({ failures: [odd(1, 'lint failed'), odd(2, 'the build broke')] })),
    ).toBeUndefined()
  })
  it('is nothing when no queued task carries the test', () => {
    expect(recogniseQueue(facts({ queue: readOf([queued(5), queued(6)]) }))).toBeUndefined()
  })
  it('never counts the task that carries the test as one that failed on it', () => {
    expect(recogniseQueue(facts({ failures: [failure(1), failure(7)] }))).toBeUndefined()
  })
  it('is unknown when the queue could not be read', () => {
    expect(recogniseQueue(facts({ queue: unread('the queue', 'no table') }))).toMatchObject({
      kind: 'unknown',
      taskId: 2,
    })
  })
  it('names the repositories worth reading', () => {
    const other = failure(3, { repository: 'o/other' })
    expect(repositoriesWithRepeatedTests([failure(1), failure(2), other])).toEqual(['o/sdk'])
  })
})

describe('work held behind a fix', () => {
  const held = [{ repository: 'o/sdk', test: 'remphase reports one fact left out of 501' }]
  const exception = (over: Partial<TaskException> = {}): TaskException => ({
    kind: 'checks_unchanged',
    taskId: 1,
    head: 'abc',
    evidence: said(),
    ...over,
  })
  it('is a failure of the same test in the same repository', () => {
    expect(isHeld(exception(), 'o/sdk', held)).toBe(true)
  })
  it('keeps numbers apart: another test of the same words is not held', () => {
    const other = [{ repository: 'o/sdk', test: 'remphase reports one fact left out of 500' }]
    expect(isHeld(exception(), 'o/sdk', other)).toBe(false)
  })
  it('is not an exception that is no failure, whatever its task failed on before', () => {
    expect(isHeld(exception({ kind: 'stalled' }), 'o/sdk', held, [said()])).toBe(false)
  })
  it('matches the whole test name: 501 is not in 5010', () => {
    expect(mentions('the test remphase reports one fact left out of 5010', held[0].test)).toBe(
      false,
    )
    expect(mentions('the test remPhase reports one fact left out of 501.', held[0].test)).toBe(true)
    expect(
      isHeld(exception({ evidence: 'remphase reports one fact left out of 5010' }), 'o/sdk', held),
    ).toBe(false)
  })
  it('holds the failures the coordinator acts on, as it holds any other failure', () => {
    for (const kind of ['checks_red', 'out_of_time', 'no_change'] as const) {
      expect(isHeld(exception({ kind }), 'o/sdk', held)).toBe(true)
    }
  })
  it('is also read from the recorded failure reason of the task', () => {
    expect(isHeld(exception({ evidence: 'no change' }), 'o/sdk', held, [said()])).toBe(true)
  })
  it('is not another repository, another failure, or the decision itself', () => {
    expect(isHeld(exception(), 'o/other', held)).toBe(false)
    expect(isHeld(exception({ evidence: 'lint failed' }), 'o/sdk', held)).toBe(false)
    expect(isHeld(exception({ kind: 'queue_blocked' }), 'o/sdk', held)).toBe(false)
  })
})
