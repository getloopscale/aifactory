import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// A pass longer than its interval must not run beside the next one (#804). `defineCron` defaults to
// `forbid` today, but a cron says so itself, so the guarantee does not rest on a default of LoopZero.
// The in-flight flag is per process: the advisory locks some crons take stay where they are.
const FORBID = /export default defineCron\(\s*'[^']+',\s*\{[^]*?^ {2}concurrency: 'forbid',$/m

function declaresForbid(source: string): boolean {
  return FORBID.test(source)
}

describe('src/server/crons', () => {
  const dir = join(__dirname, '..', 'crons')
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))

  it('declares concurrency: forbid on every cron', () => {
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      expect(declaresForbid(readFileSync(join(dir, file), 'utf8')), file).toBe(true)
    }
  })

  it('fails a cron that leaves concurrency out or allows overlap', () => {
    const cron = (option: string) =>
      `export default defineCron('x', {\n  schedule: '* * * * *',\n${option}  handler: async () => {},\n})\n`
    expect(declaresForbid(cron("  concurrency: 'forbid',\n"))).toBe(true)
    expect(declaresForbid(cron(''))).toBe(false)
    expect(declaresForbid(cron("  concurrency: 'allow',\n"))).toBe(false)
    expect(declaresForbid(`${cron('')}// concurrency: 'forbid',\n`)).toBe(false)
  })
})
