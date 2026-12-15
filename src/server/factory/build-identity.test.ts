import { describe, expect, it } from 'vitest'

import { readBuildCommit } from './build-identity'

const SHA = 'ab40351b'.padEnd(40, '0')

describe('readBuildCommit', () => {
  it('reads the commit the build wrote', () => {
    expect(readBuildCommit(() => JSON.stringify({ commit: SHA }))).toBe(SHA)
  })

  it('is null for a build with no commit, a missing file or something that is not a commit', () => {
    expect(readBuildCommit(() => JSON.stringify({ commit: null }))).toBeNull()
    expect(
      readBuildCommit(() => {
        throw new Error('ENOENT')
      }),
    ).toBeNull()
    expect(readBuildCommit(() => '{not json')).toBeNull()
    expect(readBuildCommit(() => JSON.stringify({ commit: 'ab40351b' }))).toBeNull()
  })
})
