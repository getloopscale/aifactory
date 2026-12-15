import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { GUIDE_IDS } from '../../shared/guides'
import { SCOPE_DRAFTER_SPEC } from '../coordinator/draft'
import { assistantSystem, assistantTools, oneShotAssistant } from '../factory/assistant'
import { CHAT_SPEC } from '../factory/chat-agent'
import { guideSpec } from '../factory/guides'
import { HISTORY_TOOLS } from '../agents/tools/history'
import { buildPrompt } from '../factory/harness'
import { publicUntrusted } from '../factory/issue-trust'
import { improverPrompt } from '../agents/prompts/improver'
import { planPrompt } from '../factory/plan'
import { reviewPrompt } from '../factory/review'
import { UNBLOCKER_SPEC } from '../coordinator/unblocker'
import { CURATOR_SPEC } from './curator-agent'
import { ACCEPTANCE_DRAFTER_SPEC, READINESS_JUDGE_SPEC } from '../scheduler/judge'
import { SCORER_SPECS } from '../scoring/judge'
import { SECURITY_JUDGE_SPEC } from '../coordinator/security-judgement'

import { SANDBOX_KNOWLEDGE_DIR } from './format'
import { ASSISTANT_KNOWLEDGE_NOTE, knowledgeRules } from './prompt'

/** Every source file of the server, without the tests. */
function sources(dir = 'src/server'): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) return []
    return [{ path, text: readFileSync(path, 'utf8') }]
  })
}

/**
 * The files that start a sandbox no agent runs in: only commands the factory itself chose run there, so
 * there is nobody to read a knowledge feed. A file listed here may not mention a harness.
 */
const NO_AGENT = ['src/server/factory/prove-checks.ts']

/**
 * Agents whose output is public and whose input is untrusted: the review of a pull request the factory did
 * not open reads a stranger's diff and description, and its answer is a public comment. An injection in the
 * diff could make it quote the owner's knowledge, so private context has no safe use there: these files
 * open no knowledge feed and give no knowledge tool. Only the external reviewer belongs here.
 */
const PUBLIC_UNTRUSTED = ['src/server/factory/external-review.ts']

/**
 * Agents that use the product the way a person outside the factory does (the dogfooding team, ADR 0015): what
 * they write becomes a public issue, and an end user has no clone of any repository and none of the owner's
 * private notes. These files open no feed, clone nothing and never sign GitHub on the firewall.
 */
const END_USER = ['src/server/dogfood/session.ts']

/**
 * Runs whose input may be a stranger's and whose output is public on some issues only: a task's run reads the
 * issue, and its builder's question and pull request are public. When the issue's author cannot write to a public
 * repository (`publicUntrusted`, #843), `run-task.ts` says so and the run opens no feed, at the start or at a
 * renewal; for every other issue it opens one. Every `KnowledgeFeed.open(` of these files is behind that choice.
 */
const PUBLIC_UNTRUSTED_ISSUE = [
  'src/server/factory/conversation.ts',
  'src/server/factory/run.ts',
  'src/server/factory/terminal-session.ts',
]
/** The files of `PUBLIC_UNTRUSTED_ISSUE` that read the issue's trust themselves, as `run-task.ts` does for `run.ts`. */
const ASKS_TRUST = ['src/server/factory/conversation.ts', 'src/server/factory/terminal-session.ts']

/** The assistants that answer in one round (`oneShotAssistant`), where the SDK turns tools off (#910). */
const ONE_ROUND_SPECS = [
  SCOPE_DRAFTER_SPEC,
  UNBLOCKER_SPEC,
  READINESS_JUDGE_SPEC,
  ACCEPTANCE_DRAFTER_SPEC,
  CURATOR_SPEC,
  SECURITY_JUDGE_SPEC,
  ...Object.values(SCORER_SPECS),
]

/** The files that run one, so a new one is added to `ONE_ROUND_SPECS` too. */
const ONE_ROUND_FILES = [
  'src/server/coordinator/draft.ts',
  'src/server/coordinator/security-judgement.ts',
  'src/server/coordinator/unblocker.ts',
  'src/server/knowledge/curator-agent.ts',
  'src/server/scheduler/judge.ts',
  'src/server/scoring/judge.ts',
]

/**
 * Every tool the factory defines (`tool('<name>')` under `agents/tools/`) whose name cannot be a plain word: a prompt
 * may say "propose", never "history_read".
 */
function toolNames(): string[] {
  return sources('src/server/agents/tools').flatMap((f) =>
    [...f.text.matchAll(/\btool\('([a-z]+_[a-z_]+)'\)/g)].map((m) => m[1]!),
  )
}

/** The tools a prompt names, as whole words. */
function namedTools(system: string, names: string[]): string[] {
  return names.filter((name) => new RegExp(`\\b${name}\\b`).test(system))
}

/**
 * The knowledge base is part of what an agent is, not something each one may opt into: whatever agent the
 * factory runs, in a sandbox or in the panel, reads the same base. These tests fail when an agent is added
 * that would not.
 */
describe('every agent of the factory reads the knowledge base', () => {
  it('in the panel: every assistant is built by buildAssistant, which gives it the base', () => {
    const direct = sources()
      .filter((f) => f.text.includes('AgentBuilder.create('))
      .map((f) => f.path)
    expect(direct).toEqual(['src/server/factory/assistant.ts'])
  })

  it('in the panel: the chat and every guide have the two tools of the base, and are told of it', () => {
    for (const spec of [CHAT_SPEC, ...GUIDE_IDS.map((id) => guideSpec(id))]) {
      expect(Object.keys(assistantTools(spec))).toEqual(
        expect.arrayContaining(['knowledge_search', 'knowledge_read']),
      )
      expect(assistantSystem(spec)).toContain(ASSISTANT_KNOWLEDGE_NOTE)
    }
  })

  it('in the panel: an assistant that answers in one round states it has no tool of the base, and is told nothing of it (#843, #910)', () => {
    for (const spec of ONE_ROUND_SPECS) {
      expect(spec.knowledge).toBe(false)
      const tools = Object.keys(assistantTools(spec))
      expect(tools).not.toContain('knowledge_search')
      expect(tools).not.toContain('knowledge_read')
      expect(assistantSystem(spec)).toBe(spec.system)
      expect(spec.system).not.toMatch(/knowledge base|knowledge_search|knowledge_read/i)
    }
  })

  it('in the panel: an assistant that answers in one round declares no tool and its prompt names none (#1047)', () => {
    const names = toolNames()
    expect(names).toEqual(expect.arrayContaining(['knowledge_search', 'history_read']))
    for (const spec of ONE_ROUND_SPECS) {
      expect(spec.tools).toEqual({})
      expect(namedTools(spec.system, names)).toEqual([])
      expect(spec.system).not.toMatch(/\byour tools\b|\bwith (the|your) tools?\b/i)
    }
    expect(namedTools('Read more with history_read first.', names)).toEqual(['history_read'])
    expect(namedTools('You have no tools.', names)).toEqual([])
  })

  it('in the panel: every one-round assistant is listed, and one that would read the base is refused (#910)', () => {
    const files = sources()
      .filter(
        (f) => f.text.includes('oneShotAssistant(') && f.path !== 'src/server/factory/assistant.ts',
      )
      .map((f) => f.path)
    expect(files.sort()).toEqual(ONE_ROUND_FILES)
    expect(() =>
      oneShotAssistant('probe', 'model', { system: 's', tools: {}, asks: {} }, 0.01),
    ).toThrow(/one round/)
  })

  it('in a sandbox: every file that starts one opens the knowledge feed on it', () => {
    const starters = sources().filter(
      (f) =>
        !f.path.endsWith('factory/sandbox.ts') &&
        !NO_AGENT.includes(f.path) &&
        !PUBLIC_UNTRUSTED.includes(f.path) &&
        !END_USER.includes(f.path) &&
        /\b(createIsolatedSandbox|restoreIsolatedSandbox)\(/.test(f.text),
    )
    expect(starters.length).toBeGreaterThan(0)
    for (const file of starters) {
      expect({ file: file.path, feed: file.text.includes('KnowledgeFeed.open(') }).toEqual({
        file: file.path,
        feed: true,
      })
    }
  })

  it('in a sandbox: the workspace of a code session is among the starters, and opens the feed', () => {
    const file = sources().find((f) => f.path.endsWith('code/workspace.ts'))
    expect(file?.text).toMatch(/\bcreateIsolatedSandbox\(/)
    expect(file?.text).toContain('KnowledgeFeed.open(')
  })

  it('in a sandbox: a file excused from the feed runs no agent there', () => {
    const excused = sources().filter((f) => NO_AGENT.includes(f.path))
    expect(excused.map((f) => f.path)).toEqual(NO_AGENT)
    for (const file of excused) {
      expect({
        file: file.path,
        agent: /harness|\.prepare\?\.\(|agent\.run\(/i.test(file.text),
      }).toEqual({ file: file.path, agent: false })
    }
  })

  it('in a sandbox: an agent of public output and untrusted input never opens a feed or reads the base', () => {
    const listed = sources().filter((f) => PUBLIC_UNTRUSTED.includes(f.path))
    expect(listed.map((f) => f.path)).toEqual(PUBLIC_UNTRUSTED)
    expect(PUBLIC_UNTRUSTED).toEqual(['src/server/factory/external-review.ts'])
    const opening = sources()
      .filter((f) => f.text.includes('KnowledgeFeed.open('))
      .map((f) => f.path)
    expect(opening.filter((p) => PUBLIC_UNTRUSTED.includes(p))).toEqual([])
    for (const file of listed) {
      // A stranger's code is read, never run: the reviewer starts without a shell.
      expect(file.text).toContain('readFilesOnly: true')
      expect(
        /knowledge/i.test(file.text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')),
      ).toBe(false)
    }
  })

  it('in a sandbox: an agent that uses the product as an end user gets no base, no clone and no GitHub credential', () => {
    const listed = sources().filter((f) => END_USER.includes(f.path))
    expect(listed.map((f) => f.path)).toEqual(END_USER)
    for (const file of listed) {
      const code = file.text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      expect({
        file: file.path,
        knowledge: /knowledge/i.test(code),
        clones: /cloneRepository|git clone/.test(code),
        signsGithub: /githubEgress|installationToken/.test(code),
        browser: code.includes("image: 'browser'"),
      }).toEqual({
        file: file.path,
        knowledge: false,
        clones: false,
        signsGithub: false,
        browser: true,
      })
    }
  })

  it("in a sandbox: a run on a stranger's issue of a public repository opens no feed, by a stated choice (#843)", () => {
    expect(publicUntrusted('NONE', false)).toBe(true)
    expect(publicUntrusted('NONE', undefined)).toBe(true)
    expect(publicUntrusted('NONE', true)).toBe(false)
    expect(publicUntrusted('COLLABORATOR', false)).toBe(false)
    const listed = sources().filter((f) => PUBLIC_UNTRUSTED_ISSUE.includes(f.path))
    expect(listed.map((f) => f.path)).toEqual(PUBLIC_UNTRUSTED_ISSUE)
    for (const file of listed) {
      const lines = file.text.split('\n')
      const opens = lines.flatMap((line, at) => (line.includes('KnowledgeFeed.open(') ? [at] : []))
      expect(opens.length).toBeGreaterThan(0)
      for (const at of opens) {
        const before = lines.slice(Math.max(0, at - 5), at).join('\n')
        expect({
          file: file.path,
          line: at + 1,
          guarded: /knowledge [!=]== false/.test(before),
        }).toEqual({ file: file.path, line: at + 1, guarded: true })
      }
    }
    const runTask = readFileSync('src/server/factory/run-task.ts', 'utf8')
    expect(runTask).toContain('knowledgeAllowed(')
    expect(runTask).toContain('knowledge: read.knowledge')
    expect(readFileSync('src/server/factory/knowledge-allowed.ts', 'utf8')).toContain(
      'publicUntrusted(',
    )
    for (const path of ASKS_TRUST) {
      expect({ path, asks: readFileSync(path, 'utf8').includes('knowledgeAllowed(') }).toEqual({
        path,
        asks: true,
      })
    }
  })

  it('in a sandbox: the builder, the reviewer and the planner are told the same about it', () => {
    const rules = knowledgeRules(SANDBOX_KNOWLEDGE_DIR)
    const issue = { repo: 'o/r', issueNumber: 1, title: 't', body: 'b', branch: 'factory/1' }
    const dir = SANDBOX_KNOWLEDGE_DIR
    expect(buildPrompt({ ...issue, knowledgeDir: dir })).toContain(rules)
    expect(reviewPrompt({ ...issue, baseSha: 'abc', knowledgeDir: dir })).toContain(rules)
    expect(planPrompt({ repo: 'o/r', goal: 'g', knowledgeDir: dir })).toContain(rules)
    expect(improverPrompt({ repo: 'o/r', kind: 'stale_doc', knowledgeDir: dir })).toContain(rules)
  })

  it('in a sandbox: an agent without a base delivered is told nothing about one', () => {
    const issue = { repo: 'o/r', issueNumber: 1, title: 't', body: 'b', branch: 'factory/1' }
    expect(buildPrompt(issue)).not.toContain(SANDBOX_KNOWLEDGE_DIR)
    expect(reviewPrompt({ ...issue, baseSha: 'abc' })).not.toContain(SANDBOX_KNOWLEDGE_DIR)
    expect(planPrompt({ repo: 'o/r', goal: 'g' })).not.toContain(SANDBOX_KNOWLEDGE_DIR)
    expect(improverPrompt({ repo: 'o/r', kind: 'stale_doc' })).not.toContain(SANDBOX_KNOWLEDGE_DIR)
  })
})

describe('only the assistants that answer the owner read the history', () => {
  const names = Object.keys(HISTORY_TOOLS)

  it('the chat and every guide declare both tools, and no other agent does', () => {
    for (const spec of [CHAT_SPEC, ...GUIDE_IDS.map((id) => guideSpec(id))]) {
      expect(Object.keys(spec.tools)).toEqual(expect.arrayContaining(names))
    }
    for (const spec of [SCOPE_DRAFTER_SPEC, UNBLOCKER_SPEC, READINESS_JUDGE_SPEC, CURATOR_SPEC]) {
      for (const name of names) expect(Object.keys(assistantTools(spec))).not.toContain(name)
    }
  })

  it('the external reviewer has neither tool', () => {
    const text = readFileSync(PUBLIC_UNTRUSTED[0]!, 'utf8')
    for (const name of [...names, 'tools/history', 'HISTORY_TOOLS']) {
      expect(text).not.toContain(name)
    }
  })

  it('no file but the specs of the chat and the guides uses the tools', () => {
    const users = sources()
      .filter((f) => /HISTORY_TOOLS|historySearchTool|historyReadTool/.test(f.text))
      .map((f) => f.path)
      .sort()
    expect(users).toEqual([
      'src/server/agents/tools/history.ts',
      'src/server/factory/chat-agent.ts',
      'src/server/factory/guides.ts',
    ])
  })
})

/**
 * How each file that starts a sandbox keeps the GitHub credential off the firewall while code the factory did not
 * write runs there (GHSA-frpp-5gq6-h37x): the call in the file that does it. A new file that starts a sandbox is
 * not here until someone has read how it handles the credential, so the test below fails for it.
 */
const CREDENTIAL_BOUNDARY: Record<string, { how: string; calls: string[] }> = {
  'src/server/factory/run.ts': {
    how: 'created and restored without it; `GithubGate` attaches it around the clone, fetch and push only',
    calls: ['withoutCredential(spec)', 'gateOf(', 'githubGate('],
  },
  'src/server/factory/plan.ts': {
    how: 'taken off after the clone, before the planner is prepared',
    calls: ['dropGithubCredential('],
  },
  'src/server/factory/conversation.ts': {
    how: 'taken off after the clone, before the agent is prepared',
    calls: ['dropGithubCredential('],
  },
  'src/server/factory/terminal-session.ts': {
    how: 'taken off after the clone, before the agent is prepared',
    calls: ['dropGithubCredential('],
  },
  'src/server/code/workspace.ts': {
    how: 'restored and reconnected without it, taken off after a new clone; the push attaches it for itself',
    calls: ['dropGithubCredential(', 'withoutGithubCredential('],
  },
  'src/server/factory/external-review.ts': {
    how: 'GitHub leaves the firewall after the checkout, before any code of the pull request runs',
    calls: ['updateEgress(extra)'],
  },
  'src/server/evals/run-case.ts': {
    how: 'never attached: the case clones over GitHub without a credential',
    calls: ["{ domain: 'github.com' }"],
  },
  'src/server/dogfood/session.ts': {
    how: 'never attached: the pass clones nothing and reaches GitHub unsigned, as a reader',
    calls: ["{ domain: 'github.com' }"],
  },
  'src/server/factory/prove-checks.ts': {
    how: "taken off after the clone, before the owner's setup and check commands run",
    calls: ['dropGithubCredential('],
  },
}

describe('no agent runs with the GitHub credential on the firewall', () => {
  const starters = () =>
    sources()
      .filter(
        (f) =>
          !f.path.endsWith('factory/sandbox.ts') &&
          /\b(createIsolatedSandbox|restoreIsolatedSandbox)\(/.test(f.text),
      )
      .map((f) => f.path)
      .sort()

  it('every file that starts a sandbox has had its handling of the credential read', () => {
    expect(starters()).toEqual(Object.keys(CREDENTIAL_BOUNDARY).sort())
  })

  it('every such file names at least one call that keeps the credential off, so none is waved through', () => {
    for (const [file, { calls }] of Object.entries(CREDENTIAL_BOUNDARY)) {
      expect({ file, calls: calls.length > 0 }).toEqual({ file, calls: true })
    }
  })

  it('the run creates and restores every sandbox without the credential', () => {
    const text = readFileSync('src/server/factory/run.ts', 'utf8')
    const starts = [
      ...text.matchAll(/\b(?:createIsolatedSandbox|restoreIsolatedSandbox)\(([^)]*)\)/g),
    ]
    expect(starts.length).toBeGreaterThan(0)
    for (const [call] of starts) expect(call).toContain('withoutCredential(')
  })

  it('every such file still makes the call that keeps the credential off', () => {
    for (const { path, text } of sources().filter((f) => f.path in CREDENTIAL_BOUNDARY)) {
      for (const call of CREDENTIAL_BOUNDARY[path]!.calls) {
        expect({ file: path, call, made: text.includes(call) }).toEqual({
          file: path,
          call,
          made: true,
        })
      }
    }
  })

  it('a file that clones with the credential takes it off before any code it did not write runs there', () => {
    // The first call that runs an agent or the repository's own commands, in each file that drops the credential.
    const firstUntrusted: Record<string, string> = {
      'src/server/factory/plan.ts': '.prepare?.(',
      'src/server/factory/conversation.ts': '.prepare?.(',
      'src/server/factory/terminal-session.ts': '.prepare?.(',
      'src/server/code/workspace.ts': '.prepare?.(',
      'src/server/factory/prove-checks.ts': 'prepareDeclaredPackageManager(sandbox',
    }
    const dropping = Object.entries(CREDENTIAL_BOUNDARY)
      .filter(([, { calls }]) => calls.includes('dropGithubCredential('))
      .map(([file]) => file)
      .sort()
    expect(dropping).toEqual(Object.keys(firstUntrusted).sort())
    for (const [path, untrusted] of Object.entries(firstUntrusted)) {
      const text = readFileSync(path, 'utf8')
      const dropped = text.lastIndexOf('dropGithubCredential(')
      const runs = text.indexOf(untrusted)
      expect({ file: path, before: dropped >= 0 && runs > 0 && dropped < runs }).toEqual({
        file: path,
        before: true,
      })
    }
  })
})
