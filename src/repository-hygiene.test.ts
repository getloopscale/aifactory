import { existsSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// A third-party video transcript sat at the root with no use (#911); notes like it belong outside the repository.
describe('repository hygiene', () => {
  it('keeps no third-party transcript at the root', () => {
    expect(existsSync('transcricao.txt')).toBe(false)
  })
})
