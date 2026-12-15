import { route } from 'loopzero/server/define'

import { getDb } from '../../db'
import { automationsView, readAutomationFacts } from '../../panel/automations'
import { ownerOnly } from '../../panel/policy'

/** What the factory does on its own, each mode in force and its newest decision (#1099). Reads only. */
export const GET = route()
  .policy(ownerOnly)
  .handler(async () => automationsView(process.env, await readAutomationFacts(getDb())))
  .build()
