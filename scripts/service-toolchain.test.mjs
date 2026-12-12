import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// scripts/run-server.sh ends in `loopzero start`, and the loopzero CLI refuses to run unless these packages
// resolve from the project root (requireToolchain in its CLI). A package that is only a dependency of another
// one does not resolve from there, and the service then fails at every start.
const LOOPZERO_CLI_TOOLCHAIN = ['vite', '@vitejs/plugin-react', 'typescript', 'tsx']

const ROOT = fileURLToPath(new URL('..', import.meta.url))

// The same test loopzero makes, in a process of its own: the pnpm shim that starts vitest sets NODE_PATH to the
// hoisted dependencies, so a resolve made here would find packages the service cannot. A package that hides its
// package.json behind `exports` is still installed.
const CHECK = `
const req = require('node:module').createRequire(process.cwd() + '/package.json')
try { req.resolve(process.argv[1] + '/package.json'); process.exit(0) }
catch (error) { process.exit(error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' ? 0 : 3) }
`

function resolvesFromRoot(name) {
  const env = { ...process.env }
  delete env.NODE_PATH
  const result = spawnSync(process.execPath, ['-e', CHECK, name], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  })
  if (result.status !== 0 && result.status !== 3) {
    throw new Error(`resolving ${name} from ${ROOT} exited ${result.status}: ${result.stderr}`)
  }
  return result.status === 0
}

describe('the toolchain the loopzero CLI needs to start the service', () => {
  it.each(LOOPZERO_CLI_TOOLCHAIN)('resolves %s from the project root', (name) => {
    expect(resolvesFromRoot(name)).toBe(true)
  })
})
