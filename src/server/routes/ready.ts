import { route } from '@getloopscale/loopzero/server/define'

import { getPool } from '../db'
import { checkDatabase } from '../db/health'

export const GET = route()
  // Readiness carries no data beyond up/down and a latency, so it is open like liveness. The reason
  // a check failed names the database's host, port and user, so it goes to the log only (#826).
  .policy('public')
  .handler(async () => {
    // The pool is resolved inside the probe, so a missing or unknown database is reported as
    // `down` with its reason (503) instead of throwing out of the handler.
    const database = await checkDatabase({ query: (sql) => getPool().query(sql) })
    if (database.status === 'down') {
      console.error(JSON.stringify({ event: 'readiness_failed', database }))
      return Response.json({ status: 'not_ready' }, { status: 503 })
    }
    return Response.json({ status: 'ready', database }, { status: 200 })
  })
  .build()
