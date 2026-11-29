import { getDb } from '../db'

import { errorMessage } from './error-message'
import { factoryDeps } from './deps'
import { effectiveEnv } from './settings'
import type { TaskStage } from '../db/schema'

import { enterStageFrom } from './stages'

/**
 * The stages a job that could not start fails its task from: a first run or a send-back (`intake`), a resume
 * (`waiting`) and a merge (`merge`). A `conversation` job runs for a task in `done`, `released` or `cancelled`
 * too, and its configuration failing does not make that task `failed`.
 */
export const FAILS_FROM: readonly TaskStage[] = ['intake', 'waiting', 'merge']

/**
 * What a job needs, or a task that says why it could not start. Without the credentials no stage has
 * run yet, so the failure is recorded on the task instead of leaving it queued with nothing to show.
 */
export async function jobDeps(taskId: number): Promise<ReturnType<typeof factoryDeps>> {
  try {
    // The agent the owner chose in the panel is read now, so a change applies to the next run with no restart.
    return factoryDeps(await effectiveEnv(getDb()))
  } catch (error) {
    const message = errorMessage(error)
    await enterStageFrom(getDb(), taskId, FAILS_FROM, 'failed', {
      failedAt: 'config',
      error: message,
    })
    throw error
  }
}
