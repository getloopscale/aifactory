import { describe, expect, it } from 'vitest'

import config from '../vitest.config.ts'

const unit = config.test.projects.find((p) => p.test.name === 'unit').test

// `pnpm test` on a busy host failed different tests each run, timed out and leaking work into the next (#1105).
describe('the unit suite under load', () => {
  it('runs on a share of the cores, never on all of them', () => {
    expect(config.test.maxWorkers).toMatch(/^\d+%$/)
    expect(parseInt(config.test.maxWorkers, 10)).toBeLessThan(100)
  })

  it('gives a test and a hook more than the default five seconds', () => {
    expect(unit.testTimeout).toBeGreaterThan(5_000)
    expect(unit.hookTimeout).toBeGreaterThan(5_000)
  })
})
