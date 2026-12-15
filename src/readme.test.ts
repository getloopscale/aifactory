import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { en } from './app/lib/copy/en'

const readme = readFileSync('README.md', 'utf8')

function section(heading: string): string {
  const start = readme.indexOf(`## ${heading}\n`)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = readme.indexOf('\n## ', start + 1)
  return readme.slice(start, end === -1 ? undefined : end)
}

// The README said no sample run existed after Setup gained one (#1164).
describe('README', () => {
  it('points readers without accounts to the sample run on Setup', () => {
    const before = section('Before you start')
    expect(before).not.toMatch(/no way yet to watch a task run/)
    expect(before).not.toContain('issues/1107')
    expect(before).toContain(`"${en.setup.watchSample}" on the Setup page`)
  })

  it('makes the sample run the first step from the panel', () => {
    const steps = section('First steps, from the panel')
    const first = steps.match(/^1\. (.*(?:\n {3}.*)*)/m)?.[1] ?? ''
    expect(first).toContain('Setup page')
    expect(first).toContain(`"${en.setup.watchSample}"`)
  })
})
