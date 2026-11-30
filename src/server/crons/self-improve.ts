import { defineCron } from '@getloopscale/loopzero/server/cron'

import { modeFromEnv } from '../coordinator/mode'
import { getPool } from '../db'
import { FACTORY_REPOSITORY } from '../evals/cases'
import { mainProcessOnly } from '../factory/worker-only'
import { githubPass } from '../github/budget-pass'
import { fetchIssue } from '../github/issues'
import { createIssuesApi } from '../github/issues-api'
import { actionDeps } from '../panel/deps'
import { scorePasses, type ScoringDeps } from '../scoring/apply'
import { sampleRate } from '../scoring/decide'
import { modelScorerJudges, scorerModel } from '../scoring/judge'

/**
 * The self-improvement pass, once an hour (`scoring/`, #1098, #1100): judges read a sample of the agent passes
 * that finished and, when the failures of one scorer and role are due, a proposal is recorded
 * (`FACTORY_SELF_IMPROVEMENT_MODE`). In `trial`, the default, the judges run and no issue is filed. In `auto`
 * the proposal is an issue on the factory's own repository. It opens no pull request and merges nothing.
 */
const LOCK = 'self-improvement-pass'

export default defineCron('self-improve', {
  schedule: '23 * * * *',
  concurrency: 'forbid',
  handler: mainProcessOnly(
    githubPass('self-improve', async () => {
      const mode = modeFromEnv(process.env, 'FACTORY_SELF_IMPROVEMENT_MODE')
      if (mode === 'off') return
      let deps: ScoringDeps
      try {
        const { db, github } = actionDeps()
        const issues = createIssuesApi()
        const token = async (repository: string) =>
          (await github.installationToken(repository)).token
        const model = scorerModel()
        deps = {
          db,
          rate: sampleRate(process.env),
          judge: modelScorerJudges(model),
          judgeModel: model,
          repository: FACTORY_REPOSITORY,
          readIssue: async (repository, number) =>
            fetchIssue(repository, number, await token(repository)),
          issueState: async (repository, number) => {
            const { state } = await fetchIssue(repository, number, await token(repository))
            if (!state) throw new Error(`${repository}#${number}: the issue's state was not read`)
            return state
          },
          ensureLabels: async (repository, labels) => {
            const t = await token(repository)
            for (const label of labels) await issues.ensureLabel(repository, t, label)
          },
          openIssue: async (repository, issue) =>
            issues.createIssue(repository, await token(repository), issue),
        }
      } catch (error) {
        console.error(
          JSON.stringify({ event: 'self_improve_not_configured', error: String(error) }),
        )
        return
      }
      // One pass at a time on any process, on a lock of its own: no other cron waits for a judge.
      const client = await getPool().connect()
      try {
        const taken = await client.query<{ taken: boolean }>(
          'select pg_try_advisory_lock(hashtext($1)) as taken',
          [LOCK],
        )
        if (!taken.rows[0]?.taken) return
        try {
          const result = await scorePasses(deps, mode)
          console.log(JSON.stringify({ event: 'self_improve', mode, ...result }))
        } finally {
          await client.query('select pg_advisory_unlock(hashtext($1))', [LOCK])
        }
      } finally {
        client.release()
      }
    }),
  ),
})
