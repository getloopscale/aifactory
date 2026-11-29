// Helpers of scripts/deploy.sh for the database it evaluates against and the migrations it applies.
//
//   DATABASE_URL=<url> node scripts/deploy-db.mjs names      user, database, temporary database, temporary url
//   node scripts/deploy-db.mjs pending <applied created_at>  the journal's migrations Drizzle has not applied
//   node scripts/deploy-db.mjs startup                       refuses (exit 1) when DATABASE_URL has a migration pending
//
// Drizzle applies a migration when its journal `when` is later than the newest `created_at` in
// drizzle.__drizzle_migrations, so that is the rule used here, not the file number. The URL comes from the
// environment, never an argument, since `ps` shows the arguments of every process and the URL holds the password.
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

/** The URL, user and database the evaluation copy gets: the same server, a database of its own name. Never prints the password. */
export function evaluationDatabase(url, suffix = randomBytes(4).toString('hex')) {
  const parsed = new URL(url)
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  if (!/^[A-Za-z0-9_]+$/.test(database))
    throw new Error('the database name must be letters, digits and _')
  // The factory's own role when the URL names none, as the busy check above it assumes.
  const user = decodeURIComponent(parsed.username) || 'factory'
  if (!/^[A-Za-z0-9_]+$/.test(user))
    throw new Error('the database user must be letters, digits and _')
  const temporary = `${database}_eval_${suffix}`
  parsed.pathname = `/${temporary}`
  return { user, database, temporary, url: parsed.toString() }
}

/** Names of the journal entries newer than `applied` (the newest created_at in production, 0 for none), in order. */
export function pendingMigrations(journal, applied) {
  return journal.entries.filter((e) => e.when > applied).map((e) => e.tag)
}

const APPLIED = 'select coalesce(max(created_at), 0) as applied from drizzle.__drizzle_migrations'

/**
 * Whether a process may start on the database `client` reaches: it only reads, and never migrates, since the
 * deploy applies the migrations after the evaluation and the build (#798). A history that cannot be read is a
 * refusal too: starting on a schema nobody checked is what the refusal is for. Never names the URL.
 */
export async function startupCheck(client, journal) {
  let applied
  try {
    const { rows } = await client.query(APPLIED)
    applied = Number(rows[0]?.applied)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      message: `could not read the applied migrations (${reason}); a new database is migrated with pnpm db:migrate, an existing one by scripts/deploy.sh`,
    }
  }
  if (!Number.isFinite(applied))
    return { ok: false, message: 'the applied migrations could not be read' }
  const pending = pendingMigrations(journal, applied)
  if (pending.length === 0) return { ok: true, message: '' }
  return {
    ok: false,
    message: [
      'migrations are pending and this process does not apply them; scripts/deploy.sh applies them after the evaluation and the build:',
      ...pending.map((tag) => `  ${tag}`),
    ].join('\n'),
  }
}

async function startup() {
  const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'))
  // Imported here, so `names` and `pending` run from a checkout with no dependencies installed.
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  try {
    await client.connect()
  } catch (error) {
    throw new Error(
      `could not connect to the database: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    const result = await startupCheck(client, journal)
    if (!result.ok) throw new Error(result.message)
  } finally {
    await client.end().catch(() => {})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, arg] = process.argv.slice(2)
  try {
    if (command === 'names') {
      if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
      const n = evaluationDatabase(process.env.DATABASE_URL)
      console.log([n.user, n.database, n.temporary, n.url].join('\n'))
    } else if (command === 'pending') {
      const applied = Number(arg)
      if (!Number.isFinite(applied)) throw new Error('the applied migrations could not be read')
      const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'))
      console.log(pendingMigrations(journal, applied).join('\n'))
    } else if (command === 'startup') {
      await startup()
    } else throw new Error(`unknown command ${command}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
