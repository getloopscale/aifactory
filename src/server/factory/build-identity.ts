import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The commit the running build was made from, as `scripts/build-identity.mjs` wrote it next to the build
 * (`.loopzero/build.json`) when `pnpm build` ran (#1143). `null` when the file is missing or names no full
 * commit: an unknown build is never taken for any tag's.
 */
export function readBuildCommit(
  read: () => string = () => readFileSync(join(process.cwd(), '.loopzero', 'build.json'), 'utf8'),
): string | null {
  try {
    const { commit } = JSON.parse(read()) as { commit?: unknown }
    return typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit) ? commit : null
  } catch {
    return null
  }
}

let known: string | null | undefined

/** The build's commit, read once: the file changes only with a new build, which comes with a restart. */
export function buildCommit(): string | null {
  if (known === undefined) known = readBuildCommit()
  return known
}
