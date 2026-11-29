import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// The rules are read from a copy of `.gitignore` in a repository of its own, so the answer does not
// depend on what the checkout's index holds (a tracked file is never reported as ignored).
let repo: string

const ignored = (path: string): boolean =>
  spawnSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: repo }).status === 0

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'loopzero-ignore-'))
  execFileSync('git', ['init', '-q'], { cwd: repo })
  copyFileSync('.gitignore', join(repo, '.gitignore'))
})

afterAll(() => rmSync(repo, { recursive: true, force: true }))

describe('what git keeps of .loopzero/agents', () => {
  it('ignores the registry the SDK writes at runtime (#793)', () => {
    expect(ignored('.loopzero/agents/registry.json')).toBe(true)
  })

  it('still tracks a Markdown subagent definition', () => {
    expect(ignored('.loopzero/agents/example.md')).toBe(false)
  })

  it('still ignores the rest of .loopzero, so the check is not passing by ignoring nothing', () => {
    expect(ignored('.loopzero/memory/notes.json')).toBe(true)
  })
})
