// Each job of one attempt reads `attempt`: delivered a second time (its worker stopped and the lease lapsed), it
// records the failure of what it ran and does not run it again (#796).
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  decideGiveBack,
  decideStopped,
  redelivered,
  replacementKey,
  WORKER_STOPPED,
} from './job-redelivery'

const m = vi.hoisted(() => ({
  db: { sentinel: 'db' },
  failStoppedTask: vi.fn(async () => ({ status: 'failed', stage: 'build' })),
  giveBackStoppedResume: vi.fn(async (): Promise<unknown> => ({ status: 'kept', reason: 'r' })),
  inTransactionForResume: { sentinel: 'inTransactionForResume' },
  failStoppedDeliveries: vi.fn(async () => 1),
  failStoppedPlan: vi.fn(async () => true),
  failStoppedProof: vi.fn(async () => true),
  failStoppedTurn: vi.fn(async () => true),
  runTask: vi.fn(async () => ({ status: 'done' })),
  resumeTask: vi.fn(async () => ({ status: 'done' })),
  mergeTask: vi.fn(async () => ({ status: 'done' })),
  deliverPending: vi.fn(async () => []),
  runPlan: vi.fn(async () => {}),
  runProof: vi.fn(async () => {}),
  runTurn: vi.fn(async () => ({ status: 'done' })),
  jobDeps: vi.fn(async () => ({})),
  deferJobWhilePaused: vi.fn(async () => false),
  deferJobWhileTerminal: vi.fn(async () => false),
  startReadiness: vi.fn(async () => false),
}))

vi.mock('../db', () => ({ getDb: () => m.db }))
vi.mock('./job-redelivery', async (original) => ({
  ...(await original<typeof import('./job-redelivery')>()),
  failStoppedTask: m.failStoppedTask,
  giveBackStoppedResume: m.giveBackStoppedResume,
}))
vi.mock('./resume-queue', () => ({ inTransactionForResume: m.inTransactionForResume }))
vi.mock('./merge-task', () => ({ mergeTask: m.mergeTask, mergeDetailOf: vi.fn() }))
vi.mock('./run-task', () => ({ runTask: m.runTask, resumeTask: m.resumeTask }))
vi.mock('./job-deps', () => ({ jobDeps: m.jobDeps }))
vi.mock('./lease', () => ({ withLeaseHeartbeat: async (_e: unknown, run: () => unknown) => run() }))
vi.mock('./provider-pause-store', () => ({
  deferJobWhilePaused: m.deferJobWhilePaused,
  deferJobAfterRefusal: vi.fn(),
  pauseOnRefusal: vi.fn(),
}))
vi.mock('./task-writer', () => ({
  deferJobWhileTerminal: m.deferJobWhileTerminal,
  holdJobForTerminal: vi.fn(),
}))
vi.mock('./send-back', () => ({ sendBackWithdrawn: async () => false }))
vi.mock('./run-support', () => ({ runContinuation: () => undefined }))
vi.mock('../scheduler/start-readiness', () => ({ startReadiness: m.startReadiness }))
vi.mock('./conversation', () => ({
  deliverPending: m.deliverPending,
  failStoppedDeliveries: m.failStoppedDeliveries,
}))
vi.mock('./plan', () => ({ runPlan: m.runPlan, failStoppedPlan: m.failStoppedPlan }))
vi.mock('./plan-deps', () => ({ planDeps: () => ({}) }))
vi.mock('./settings', () => ({ effectiveEnv: async () => ({}) }))
vi.mock('../panel/deps', () => ({ proofDeps: () => ({}) }))
vi.mock('../panel/prove', () => ({ runProof: m.runProof, failStoppedProof: m.failStoppedProof }))
vi.mock('../code/turn', () => ({ runTurn: m.runTurn }))
vi.mock('../code/store', () => ({ failStoppedTurn: m.failStoppedTurn }))
vi.mock('../code/slots', () => ({ codeMaxSandboxes: () => 1, underCapLock: vi.fn() }))
vi.mock('../code/workspace', () => ({ workspaceStore: () => ({}) }))
vi.mock('./deps', () => ({ factoryDeps: () => ({ github: {} }) }))
vi.mock('./harness-registry', () => ({ harnessRegistry: () => ({}) }))
vi.mock('./job-backend', () => ({ jobBackend: () => ({ enqueue: vi.fn() }) }))
vi.mock('../trace/record', () => ({ recordPass: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

const deliver = async (module: string, input: Record<string, unknown>, attempt: number) => {
  const job = (await import(module)).default
  await job.handler({ input, signal: undefined, extendLease: async () => {}, attempt })
}

describe('a second delivery of a job of one attempt', () => {
  it('fails the run of run-task before it waits, reads its deps or starts a sandbox', async () => {
    await deliver('../jobs/run-task', { taskId: 7 }, 2)

    expect(m.failStoppedTask).toHaveBeenCalledWith(m.db, 7, {
      job: 'run-task',
      attempt: 2,
      event: 'run_stopped',
    })
    expect(m.deferJobWhilePaused).not.toHaveBeenCalled()
    expect(m.jobDeps).not.toHaveBeenCalled()
    expect(m.runTask).not.toHaveBeenCalled()
  })

  it('fails the resume of resume-task instead of resuming it again', async () => {
    await deliver('../jobs/resume-task', { taskId: 7, questionId: 3 }, 2)

    expect(m.failStoppedTask).toHaveBeenCalledWith(m.db, 7, {
      job: 'resume-task',
      attempt: 2,
      event: 'run_stopped',
    })
    expect(m.resumeTask).not.toHaveBeenCalled()
  })

  it('gives back the answer of resume-task whose worker stopped before the run left waiting (#947)', async () => {
    m.giveBackStoppedResume.mockResolvedValueOnce({ status: 'requeued', idempotencyKey: 'k' })

    await deliver('../jobs/resume-task', { taskId: 7, questionId: 3 }, 2)

    expect(m.giveBackStoppedResume).toHaveBeenCalledWith(m.inTransactionForResume, 7, 3)
    expect(m.failStoppedTask).not.toHaveBeenCalled()
    expect(m.deferJobWhilePaused).not.toHaveBeenCalled()
    expect(m.resumeTask).not.toHaveBeenCalled()
  })

  it('fails the merge of merge-task for its own commit instead of acknowledging it', async () => {
    await deliver('../jobs/merge-task', { taskId: 7, sha: 'abc1234' }, 2)

    expect(m.failStoppedTask).toHaveBeenCalledWith(m.db, 7, {
      job: 'merge-task',
      attempt: 2,
      event: 'merge_stopped',
      sha: 'abc1234',
    })
    expect(m.mergeTask).not.toHaveBeenCalled()
  })

  it('fails the claimed message of conversation instead of asking the agent again', async () => {
    await deliver('../jobs/conversation', { taskId: 7 }, 2)

    expect(m.failStoppedDeliveries).toHaveBeenCalledWith(m.db, 7, WORKER_STOPPED)
    expect(m.deliverPending).not.toHaveBeenCalled()
  })

  it('fails the plan of plan-run instead of planning again', async () => {
    await deliver('../jobs/plan-run', { planId: 4 }, 2)

    expect(m.failStoppedPlan).toHaveBeenCalledWith(m.db, 4, WORKER_STOPPED)
    expect(m.runPlan).not.toHaveBeenCalled()
  })

  it('fails the proof of prove-checks instead of starting a second sandbox', async () => {
    const input = { repository: 'paulo/app', at: '2026-11-29T09:00:00.000Z', kind: 'checks' }
    await deliver('../jobs/prove-checks', input, 2)

    expect(m.failStoppedProof).toHaveBeenCalledWith(m.db, input, WORKER_STOPPED)
    expect(m.runProof).not.toHaveBeenCalled()
  })

  it('fails the turn of code-turn instead of running the message again', async () => {
    await deliver('../jobs/code-turn', { sessionId: 's-1' }, 2)

    expect(m.failStoppedTurn).toHaveBeenCalledWith('s-1', WORKER_STOPPED)
    expect(m.runTurn).not.toHaveBeenCalled()
  })
})

describe('a first delivery', () => {
  it.each([
    ['../jobs/run-task', { taskId: 7 }, m.runTask],
    ['../jobs/merge-task', { taskId: 7, sha: 'abc1234' }, m.mergeTask],
    ['../jobs/plan-run', { planId: 4 }, m.runPlan],
  ] as const)('of %s runs its work and fails nothing', async (module, input, work) => {
    await deliver(module, input, 1)

    expect(work).toHaveBeenCalled()
    expect(m.failStoppedTask).not.toHaveBeenCalled()
    expect(m.failStoppedPlan).not.toHaveBeenCalled()
  })
})

describe('redelivered', () => {
  it('is only a delivery after the first', () => {
    expect(redelivered(1)).toBe(false)
    expect(redelivered(2)).toBe(true)
  })
})

describe('decideStopped', () => {
  const run = { job: 'run-task', attempt: 2, event: 'run_stopped' } as const
  const merge = { job: 'merge-task', attempt: 2, event: 'merge_stopped', sha: 'abc1234' } as const

  it('fails a run left queued or in one of its stages', () => {
    expect(decideStopped({ stage: 'build' }, run)).toEqual({ status: 'failed', stage: 'build' })
    expect(decideStopped({ stage: 'intake' }, run)).toEqual({ status: 'failed', stage: 'intake' })
  })

  it('leaves to its merge job the work a run approved, and alone a task whose run ended', () => {
    expect(decideStopped({ stage: 'merge' }, run).status).toBe('skipped')
    expect(decideStopped({ stage: 'done' }, run).status).toBe('skipped')
    expect(decideStopped({ stage: 'cancelled' }, run).status).toBe('skipped')
  })

  it('fails a merge left in merge or at its pull request, for its own commit only', () => {
    expect(decideStopped({ stage: 'pr' }, merge, 'abc1234')).toEqual({
      status: 'failed',
      stage: 'pr',
    })
    expect(decideStopped({ stage: 'merge' }, merge, 'def5678')).toEqual({
      status: 'skipped',
      reason: 'the merge the task waits for is of def5678, not abc1234',
    })
    expect(decideStopped({ stage: 'done' }, merge, 'abc1234').status).toBe('skipped')
  })
})

describe('decideGiveBack', () => {
  const claimedAt = new Date('2026-11-29T10:00:00.000Z')
  const asked = {
    id: 3,
    origin: 'agent',
    answer: 'Yes, count it.',
    resumedAt: claimedAt,
  } as const satisfies Parameters<typeof decideGiveBack>[1]

  it('gives back the claim of the newest answered question of a task still waiting', () => {
    expect(decideGiveBack('waiting', asked, 3)).toEqual({
      status: 'requeued',
      idempotencyKey: replacementKey(3, claimedAt),
    })
  })

  it('gives each claim a key of its own, never the key of the job that was delivered again', () => {
    const later = replacementKey(3, new Date(claimedAt.getTime() + 1))
    expect(replacementKey(3, claimedAt)).not.toBe(later)
    expect(replacementKey(3, claimedAt)).not.toBe('resume-3')
  })

  it('keeps the claim of a task that left waiting, so its run fails as before', () => {
    expect(decideGiveBack('build', asked, 3).status).toBe('kept')
    expect(decideGiveBack('cancelled', asked, 3).status).toBe('kept')
  })

  it('keeps the claim of another or an older question', () => {
    expect(decideGiveBack('waiting', asked, 2).status).toBe('kept')
    expect(decideGiveBack('waiting', undefined, 3).status).toBe('kept')
  })

  it('gives back nothing that was not answered, not claimed, or not asked by the agent', () => {
    expect(decideGiveBack('waiting', { ...asked, resumedAt: null }, 3).status).toBe('kept')
    expect(decideGiveBack('waiting', { ...asked, answer: null }, 3).status).toBe('kept')
    expect(decideGiveBack('waiting', { ...asked, origin: 'readiness' }, 3).status).toBe('kept')
  })
})
