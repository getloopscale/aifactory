import { route } from 'loopzero/server/define'

import type { RepositoriesView } from '../../../shared/panel'
import { ownerOnly } from '../../panel/policy'
import { workDeps } from '../../panel/deps'
import { listRepositories } from '../../panel/work'

/** What the page gets when the factory has no GitHub App to ask: nothing listed, and the reason named. */
const NOT_CONFIGURED: RepositoriesView = {
  repositories: [],
  agents: [],
  installUrl: null,
  installations: [],
  owner: null,
  error: null,
  notConfigured: 'github_app',
}

/** The App is set when both of its variables are; `workDeps` throws otherwise, before any read could be caught. */
const appConfigured = (env: NodeJS.ProcessEnv) =>
  Boolean(env.GITHUB_APP_ID) && Boolean(env.GITHUB_APP_PRIVATE_KEY_PATH)

export const GET = route()
  .policy(ownerOnly)
  .handler(async () => (appConfigured(process.env) ? listRepositories(workDeps()) : NOT_CONFIGURED))
  .build()
