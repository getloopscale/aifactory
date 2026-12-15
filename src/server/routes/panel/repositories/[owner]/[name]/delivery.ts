import { route } from 'loopzero/server/define'
import { z } from 'zod'

import { getDb } from '../../../../../db'
import { refusal } from '../../../../../panel/deps'
import { latestDelivery } from '../../../../../panel/onboarding-delivery'
import { ownerOnly } from '../../../../../panel/policy'

/** The newest delivery GitHub made for the repository: its event and when it arrived, nothing else. */
export const GET = route()
  .policy(ownerOnly)
  .params(z.object({ owner: z.string().max(100), name: z.string().max(100) }))
  .handler(async ({ params }) => {
    try {
      return await latestDelivery(getDb(), `${params.owner}/${params.name}`)
    } catch (error) {
      return refusal(error)
    }
  })
  .build()
