import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { e2bSandboxProvider } from './e2b-sandbox'
import { loopcodeCredentialFromEnv, loopcodeHarness } from './harness-loopcode'
import { createIsolatedSandbox, type IsolatedSandbox } from './sandbox'

// Runs LoopCode in a real E2B sandbox on a real model: needs E2B_API_KEY and OPENROUTER_API_KEY, and is run by
// hand (`pnpm test:e2e`). The key stays on the firewall; the sandbox only ever holds the placeholder.
const harness = loopcodeHarness(loopcodeCredentialFromEnv(process.env))
let sandbox: IsolatedSandbox
const cwd = '/tmp/loopcode-e2e'

beforeAll(async () => {
  sandbox = await createIsolatedSandbox(e2bSandboxProvider(), {
    timeoutMs: 15 * 60_000,
    egress: [{ domain: 'registry.npmjs.org' }, ...(await harness.egress())],
  })
  await harness.prepare?.(sandbox.backend)
  await sandbox.backend.uploadFile(`${cwd}/NOTES.md`, 'The secret word is marigold.\n')
}, 300_000)

afterAll(async () => {
  await sandbox?.stop()
})

describe('LoopCode in a real sandbox', () => {
  it('answers a question read-only, then resumes the same session', async () => {
    const first = await harness.run(sandbox.backend, {
      prompt: 'Read NOTES.md and answer with only the secret word it names.',
      cwd,
      timeoutMs: 300_000,
      ask: true,
    })
    expect(first.ok, first.summary).toBe(true)
    expect(first.summary.toLowerCase()).toContain('marigold')
    expect(first.sessionId).toMatch(/^exec-/)

    const second = await harness.resume!(sandbox.backend, first.sessionId!, {
      prompt:
        'Without reading any file again, what was the secret word? Answer with only the word.',
      cwd,
      timeoutMs: 300_000,
      ask: true,
    })
    expect(second.ok, second.summary).toBe(true)
    expect(second.sessionId).toBe(first.sessionId)
    expect(second.summary.toLowerCase()).toContain('marigold')
  }, 600_000)
})
