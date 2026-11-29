import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import strykerVitest from '../vitest.stryker.config'

// Stryker mutates the files in `stryker.config.json` and runs only the tests `vitest.stryker.config.ts` lists, so a
// mutated module whose own test is not listed counts as measured while nothing of its own tests it (#814).
const stryker = JSON.parse(readFileSync('stryker.config.json', 'utf8')) as { mutate: string[] }
const include = strykerVitest.test?.include ?? []

/** The file a `mutate` entry names, without its line range; an entry this guard cannot read throws. */
function mutatedFile(entry: string): string {
  const file = entry.replace(/:\d+-\d+$/, '')
  if (/[*?[\]{}!]/.test(file)) throw new Error(`unsupported mutate entry: ${entry}`)
  return file
}

function siblingTests(file: string): string[] {
  const stem = file.replace(/\.tsx?$/, '')
  return [`${stem}.test.ts`, `${stem}.test.tsx`].filter((test) => existsSync(test))
}

describe('the mutation gate', () => {
  it('reads a mutate entry with or without a line range, and refuses a glob', () => {
    expect(mutatedFile('src/server/factory/review.ts:64-177')).toBe('src/server/factory/review.ts')
    expect(mutatedFile('src/server/line/decide.ts')).toBe('src/server/line/decide.ts')
    expect(() => mutatedFile('src/server/**/*.ts')).toThrow('unsupported mutate entry')
    expect(() => mutatedFile('!src/server/line/decide.ts')).toThrow('unsupported mutate entry')
  })

  it('runs the sibling test of every mutated file', () => {
    const missing = [...new Set(stryker.mutate.map(mutatedFile))]
      .flatMap(siblingTests)
      .filter((test) => !include.includes(test))
    expect(missing).toEqual([])
  })

  it('runs only test files that exist', () => {
    expect(include.filter((test) => !existsSync(test))).toEqual([])
  })
})
