#!/usr/bin/env node
// Writes the commit the build was made from into .loopzero/build.json, after `loopzero build`, so `/api/health`
// says which commit the running build serves (#1143). It is read from the checkout at build time, never at start:
// a checkout moved after the build would name source the process does not run. Without git, or outside a
// checkout, it writes no commit, and the health answer says `null`, which matches no tag.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

export function headCommit(cwd = root) {
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return /^[0-9a-f]{40}$/.test(out) ? out : null
  } catch {
    return null
  }
}

export function writeIdentity(cwd = root, commit = headCommit(cwd)) {
  mkdirSync(join(cwd, '.loopzero'), { recursive: true })
  writeFileSync(join(cwd, '.loopzero', 'build.json'), JSON.stringify({ commit }) + '\n')
  return commit
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const commit = writeIdentity()
  console.log(commit ? `build of ${commit}` : 'build of an unknown commit (no git checkout)')
}
