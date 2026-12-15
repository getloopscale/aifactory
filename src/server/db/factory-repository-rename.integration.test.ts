import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { getStorageManager } from 'loopzero/server/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getDb, getPool, readDatabaseUrl } from '../db'
import { storageFromUrl } from '../db/config'

/**
 * The owner renamed the factory's own repository on GitHub (#1172). A delivery names the new repository, so a row
 * kept under the old name would no longer be found: the migration moves every one, and leaves other repositories'.
 */
const MIGRATION = readFileSync(
  join(process.cwd(), 'drizzle/0081_factory_repository_renamed.sql'),
  'utf8',
)
const OLD = ['getloopscale', 'aifactory'].join('/')
const NEW = 'getloopscale/loopfactory'
const OTHER = 'paulo/app'

/** Every column the migration renames. */
const COLUMNS: [string, string][] = [
  ['repository', 'full_name'],
  ['code_session', 'repository'],
  ['dogfood_round', 'repository'],
  ['external_review', 'repository'],
  ['external_review', 'head_repository'],
  ['failure_signature', 'repository'],
  ['improver_decision', 'repository'],
  ['ingress', 'repository'],
  ['knowledge_curation', 'repository'],
  ['knowledge_gap', 'repository'],
  ['knowledge_note', 'repository'],
  ['line_incident', 'repository'],
  ['metric_point', 'repository'],
  ['metric_signal', 'repository'],
  ['plan', 'repository'],
  ['promotion_finding', 'repository'],
  ['promotion_wait', 'repository'],
  ['publication', 'repository'],
  ['pull_request_ci_cooldown', 'repository'],
  ['release_wait', 'repository'],
  ['review_pattern', 'repository'],
  ['task', 'repository'],
  ['watch', 'repository'],
]
const TABLES = [...new Set(COLUMNS.map(([t]) => t))]

beforeAll(async () => {
  getStorageManager().configure(storageFromUrl(readDatabaseUrl()))
  await migrate(getDb(), { migrationsFolder: 'drizzle' })
})
beforeEach(async () => {
  await getPool().query(`truncate table ${TABLES.join(', ')} restart identity cascade`)
  await getPool().query(`delete from setting where key like 'rename.%'`)
})
afterAll(async () => {
  await getPool().query(`delete from setting where key like 'rename.%'`)
  await getStorageManager().dispose()
})

/** One row in each table under `name`, with what its other columns require. */
async function seed(name: string, n: number) {
  const q = (sql: string, params: unknown[] = []) => getPool().query(sql, params)
  const [ingress] = (
    await q(
      `insert into ingress (delivery_id, event, repository, payload, outcome, code, reason)
       values ($1, 'issues', $2, '{}', 'task_created', 'taken', 'labelled') returning id`,
      [`d-${n}`, name],
    )
  ).rows as { id: number }[]
  const [task] = (
    await q(
      `insert into task (ingress_id, repository, issue_number, issue_title, display_identifier)
       values ($1, $2, $3, 'Rename', $4) returning id`,
      [ingress.id, name, n, `${name}#${n}`],
    )
  ).rows as { id: number }[]
  const t = task.id
  await q(`insert into repository (full_name) values ($1)`, [name])
  await q(
    `insert into code_session (id, title, repository, base_branch, work_branch, harness, mode, state)
     values ($2, 's', $1, 'workspace', 'code/1', 'claude-code', 'code', 'idle')`,
    [name, `session-${n}`],
  )
  await q(
    `insert into dogfood_round (repository, tag, sha, mode) values ($1, 'v1', 'abc', 'trial')`,
    [name],
  )
  await q(
    `insert into external_review (repository, pull_number, head_sha, base_ref, head_repository, author,
       author_association, title) values ($1, $2, 'abc', 'workspace', $1, 'someone', 'NONE', 'A change')`,
    [name, n],
  )
  await q(`insert into failure_signature (signature, repository) values ('sig', $1)`, [name])
  await q(
    `insert into improver_decision (repository, kind, mode, outcome, reason)
     values ($1, 'missing_test', 'trial', 'skipped', 'busy')`,
    [name],
  )
  await q(
    `insert into knowledge_curation (knowledge_repository, repository, action, mode, group_key, status, detail)
     values ('owner/knowledge', $1, 'keep', 'trial', 'g', 'pending', '{}')`,
    [name],
  )
  await q(`insert into knowledge_gap (repository, question, question_hash) values ($1, 'q', 'h')`, [
    name,
  ])
  await q(
    `insert into knowledge_note (repository, kind, body, body_hash, task_id, issue_number)
     values ($1, 'learned', 'b', 'h', $2, $3)`,
    [name, t, n],
  )
  await q(
    `insert into line_incident (repository, cause, surface, issue_number, issue_url, last_sha)
     values ($1, 'red', 'ci', $2, 'https://example.com/1', 'abc')`,
    [name, n],
  )
  await q(
    `insert into metric_point (metric, repository, day, value, samples) values ('lead', $1, '2026-12-15', 1, 1)`,
    [name],
  )
  await q(
    `insert into metric_signal (metric, repository, day, rule, tier, value, mean, sd)
     values ('lead', $1, '2026-12-15', 'r', 't', 1, 1, 0)`,
    [name],
  )
  await q(`insert into plan (repository, goal) values ($1, 'g')`, [name])
  await q(
    `insert into promotion_finding (repository, check_name, signature, for_factory, last_sha)
     values ($1, 'test', 's', false, 'abc')`,
    [name],
  )
  await q(
    `insert into promotion_wait (repository, pull_request_number, pull_request_url, sha, hold_until)
     values ($1, $2, 'https://example.com/2', 'abc', now())`,
    [name, n],
  )
  await q(
    `insert into publication (task_id, repository, release_branch, promoted_sha, actor)
     values ($1, $2, 'main', 'abc', 'owner')`,
    [t, name],
  )
  await q(`insert into pull_request_ci_cooldown (repository, retry_at) values ($1, now())`, [name])
  await q(
    `insert into release_wait (task_id, repository, pull_request_number, pull_request_url, sha, release_branch,
       bump, actor, changesets, checks) values ($1, $2, $3, 'https://example.com/3', 'abc', 'main', 'patch',
       'owner', false, '[]')`,
    [t, name, n],
  )
  await q(
    `insert into review_pattern (repository, class_key, class_name, invariant, task_ids, first_seen_at, last_seen_at)
     values ($1, 'k', 'n', 'i', '[]', now(), now())`,
    [name],
  )
  await q(
    `insert into watch (task_id, repository, sha, pull_request_number) values ($1, $2, 'abc', $3)`,
    [t, name, n],
  )
}

async function count(table: string, column: string, name: string): Promise<number> {
  const { rows } = await getPool().query<{ n: string }>(
    `select count(*) as n from "${table}" where "${column}" = $1`,
    [name],
  )
  return Number(rows[0].n)
}

async function settings(): Promise<Record<string, string>> {
  const { rows } = await getPool().query<{ key: string; value: string }>(
    `select key, value from setting where key like 'rename.%'`,
  )
  return Object.fromEntries(rows.map((r) => [r.key, r.value]))
}

describe('the migration that renames the factory repository', () => {
  it.each(COLUMNS)('leaves no %s.%s under the old name', async (table, column) => {
    await seed(OLD, 1)
    await getPool().query(MIGRATION)
    expect(await count(table, column, OLD)).toBe(0)
    expect(await count(table, column, NEW)).toBe(1)
  })

  it.each(COLUMNS)('keeps %s.%s of another repository', async (table, column) => {
    await seed(OTHER, 2)
    await getPool().query(MIGRATION)
    expect(await count(table, column, OTHER)).toBe(1)
  })

  it('renames the identifier a person reads, and keeps the stored address', async () => {
    await seed(OLD, 7)
    await getPool().query(MIGRATION)
    const { rows } = await getPool().query<{ display_identifier: string }>(
      'select display_identifier from task',
    )
    expect(rows).toEqual([{ display_identifier: `${NEW}#7` }])
    expect(await count('line_incident', 'issue_url', 'https://example.com/1')).toBe(1)
  })

  it('renames a setting key or value that names the old repository, and nothing else', async () => {
    await getPool().query(
      `insert into setting (key, value) values
         ('rename.exact', $1),
         ('rename.embedded', $2),
         ('rename.longer', $3),
         ($4, 'on')`,
      [
        OLD,
        JSON.stringify({ repository: OLD, folder: `projects/${OLD}` }),
        `${OLD}-knowledge`,
        `rename.${OLD}`,
      ],
    )
    await getPool().query(MIGRATION)
    expect(await settings()).toEqual({
      'rename.exact': NEW,
      'rename.embedded': JSON.stringify({ repository: NEW, folder: `projects/${NEW}` }),
      'rename.longer': `${OLD}-knowledge`,
      [`rename.${NEW}`]: 'on',
    })
  })

  it('can run again and changes nothing more', async () => {
    await seed(OLD, 3)
    await getPool().query(MIGRATION)
    await getPool().query(MIGRATION)
    for (const [table, column] of COLUMNS) expect(await count(table, column, NEW)).toBe(1)
  })
})
