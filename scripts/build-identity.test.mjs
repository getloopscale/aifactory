import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { headCommit, writeIdentity } from './build-identity.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const dir = () => {
  const root = mkdtempSync(join(tmpdir(), 'build-identity-'))
  roots.push(root)
  return root
}
const written = (root) => JSON.parse(readFileSync(join(root, '.loopzero', 'build.json'), 'utf8'))

describe('build identity', () => {
  it('writes the commit it is given next to the build', () => {
    const root = dir()
    const sha = 'a'.repeat(40)
    writeIdentity(root, sha)
    expect(written(root)).toEqual({ commit: sha })
  })

  it('writes no commit outside a git checkout', () => {
    const root = dir()
    expect(headCommit(root)).toBeNull()
    writeIdentity(root)
    expect(written(root)).toEqual({ commit: null })
  })
})
