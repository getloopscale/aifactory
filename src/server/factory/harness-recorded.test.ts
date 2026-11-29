import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { providerRefusal } from './harness'
import { parseClaudeResult } from './harness-claude'
import { parseCodexResult } from './harness-codex'

/**
 * What the pinned CLIs printed for a refusal of the provider, recorded on 2026-11-29 and kept verbatim
 * (`src/test/recorded/`), so a parser is tested against the CLI's own output and not only a format it assumes (#1063).
 * Claude Code 2.1.319: the 401 is the real API's answer to an invalid key; the 429 and the 500 are the CLI's
 * answer to a local server that returned the Anthropic API's error bodies. Codex 0.166.0: all three are its answer to
 * a local server (a custom provider with no retries), since the OpenAI API was not reachable from where they were
 * recorded. No real quota of either account was spent to record one.
 */
function recorded(name: string): string {
  return readFileSync(join(__dirname, '../../test/recorded', `${name}.jsonl`), 'utf8')
}

describe('a refusal recorded from Claude Code 2.1.319 (#1063)', () => {
  it.each([
    ['unauthorized', 'unauthorized'],
    ['quota', 'quota'],
    ['5xx', 'transient'],
  ] as const)('reads the recorded %s as %s', (name, refusal) => {
    const result = parseClaudeResult(1, recorded(`claude-2.1.319-${name}`), '')
    expect(result.ok).toBe(false)
    expect(providerRefusal(result)).toBe(refusal)
  })
})

describe('a refusal recorded from Codex 0.166.0 (#1063)', () => {
  it.each([
    ['unauthorized', 'unauthorized'],
    ['quota', 'quota'],
    ['5xx', 'transient'],
  ] as const)('reads the recorded %s as %s', (name, refusal) => {
    const result = parseCodexResult(1, recorded(`codex-0.166.0-${name}`), '')
    expect(result.ok).toBe(false)
    expect(providerRefusal(result)).toBe(refusal)
  })
})
