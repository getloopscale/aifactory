import { route } from '@getloopscale/loopzero/server/define'

import { getDb } from '../../../db'
import { ownerOnly } from '../../../panel/policy'
import { SettingsChange } from '../../../scoring/settings'
import { saveSettings } from '../../../scoring/settings-store'

/** Saves what the owner changed of the self-improvement settings; the cron reads it on its next pass. */
export const PUT = route()
  .policy(ownerOnly)
  .body(SettingsChange)
  .handler(async ({ body }) => saveSettings(getDb(), body))
  .build()
