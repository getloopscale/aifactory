import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CREDENTIAL_RENEWAL_MS,
  freshGithubCredential,
  attachesGithubCredential,
  githubEgress,
  githubGate,
  renewGithubCredential,
  withoutGithubCredential,
} from './credential-renewal'
import type { EgressRule, IsolatedSandbox } from './sandbox'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const basic = (token: string) =>
  `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`

function sandbox() {
  const updates: EgressRule[][] = []
  const stopped = { count: 0 }
  const box: IsolatedSandbox = {
    backend: {} as IsolatedSandbox['backend'],
    stop: async () => {
      stopped.count += 1
    },
    updateEgress: async (egress) => {
      updates.push(egress)
    },
  }
  return { box, updates, stopped }
}

const egress: EgressRule[] = [githubEgress('first'), { domain: 'registry.npmjs.org' }]

describe('renewing the GitHub credential of a running sandbox', () => {
  it('attaches a new token to github.com, keeps the other rules, and hands the token to the run', async () => {
    const { box, updates } = sandbox()
    const tokens: string[] = []
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => 'second',
      onToken: (token) => tokens.push(token),
    })

    await vi.advanceTimersByTimeAsync(CREDENTIAL_RENEWAL_MS)

    expect(updates).toEqual([[githubEgress('second'), { domain: 'registry.npmjs.org' }]])
    expect(updates[0]![0]!.headers!.authorization).toBe(basic('second'))
    expect(tokens).toEqual(['second'])
    await renewing.stop()
  })

  it('renews again at each interval, for as long as the sandbox runs', async () => {
    const { box, updates } = sandbox()
    let n = 0
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => `token-${++n}`,
      onToken: () => {},
    })

    await vi.advanceTimersByTimeAsync(3 * CREDENTIAL_RENEWAL_MS)

    expect(updates.map((u) => u[0]!.headers!.authorization)).toEqual([
      basic('token-1'),
      basic('token-2'),
      basic('token-3'),
    ])
    await renewing.stop()
  })

  it('stops renewing once the sandbox is stopped, and stops the sandbox', async () => {
    const { box, updates, stopped } = sandbox()
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => 'x',
      onToken: () => {},
    })

    await renewing.stop()
    await vi.advanceTimersByTimeAsync(2 * CREDENTIAL_RENEWAL_MS)

    expect(stopped.count).toBe(1)
    expect(updates).toEqual([])
  })

  it('stops renewing once the sandbox is saved to a snapshot, which stops it, and returns the snapshot', async () => {
    const { box, updates } = sandbox()
    const saved = { count: 0 }
    box.snapshot = async () => {
      saved.count += 1
      return 'snap-1'
    }
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => 'second',
      onToken: () => {},
    })

    expect(await renewing.snapshot!()).toBe('snap-1')
    await vi.advanceTimersByTimeAsync(2 * CREDENTIAL_RENEWAL_MS)

    expect(saved.count).toBe(1)
    expect(updates).toEqual([])
  })

  it('keeps the token it has and says so when a renewal fails, and tries again at the next interval', async () => {
    const { box, updates } = sandbox()
    const tokens: string[] = []
    const failures: unknown[] = []
    let calls = 0
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => {
        calls += 1
        if (calls === 1) throw new Error('GitHub answered 502')
        return 'after-failure'
      },
      onToken: (token) => tokens.push(token),
      onFailure: (error) => failures.push(error),
    })

    await vi.advanceTimersByTimeAsync(CREDENTIAL_RENEWAL_MS)
    expect(String(failures[0])).toMatch(/GitHub answered 502/)
    expect(tokens).toEqual([])

    await vi.advanceTimersByTimeAsync(CREDENTIAL_RENEWAL_MS)
    expect(tokens).toEqual(['after-failure'])
    expect(updates).toHaveLength(1)
    await renewing.stop()
  })

  it('does not hand the run a token the firewall did not take', async () => {
    const { box } = sandbox()
    box.updateEgress = async () => {
      throw new Error('proxy gone')
    }
    const tokens: string[] = []
    const renewing = renewGithubCredential(box, egress, {
      mint: async () => 'new',
      onToken: (token) => tokens.push(token),
      onFailure: () => {},
    })

    await vi.advanceTimersByTimeAsync(CREDENTIAL_RENEWAL_MS)

    expect(tokens).toEqual([])
    await renewing.stop()
  })

  it('refuses a sandbox that cannot renew its credentials, since its run would outlive them', () => {
    const { box } = sandbox()
    delete box.updateEgress

    expect(() =>
      renewGithubCredential(box, egress, { mint: async () => 'x', onToken: () => {} }),
    ).toThrow(/cannot renew the credentials of a running sandbox/)
  })
})

describe('a GitHub token minted for a sandbox that just started', () => {
  it('attaches a token minted now and hands it to the run, without waiting for an interval', async () => {
    const { box, updates } = sandbox()
    const tokens: string[] = []

    await freshGithubCredential(box, egress, {
      mint: async () => 'after-the-wait',
      onToken: (token) => tokens.push(token),
    })

    expect(updates).toEqual([[githubEgress('after-the-wait'), { domain: 'registry.npmjs.org' }]])
    expect(tokens).toEqual(['after-the-wait'])
  })

  it('fails, handing the run nothing, when no token can be minted', async () => {
    const { box, updates } = sandbox()
    const tokens: string[] = []

    await expect(
      freshGithubCredential(box, egress, {
        mint: async () => {
          throw new Error('github is down')
        },
        onToken: (token) => tokens.push(token),
      }),
    ).rejects.toThrow(
      /could not mint a GitHub token for the sandbox that just started: .*github is down/,
    )
    expect(updates).toEqual([])
    expect(tokens).toEqual([])
  })

  it('refuses a sandbox that cannot take a new token', async () => {
    const { box } = sandbox()
    delete box.updateEgress

    await expect(
      freshGithubCredential(box, egress, { mint: async () => 'x', onToken: () => {} }),
    ).rejects.toThrow(/cannot renew the credentials of a running sandbox/)
  })
})

describe("the GitHub credential attached only around the factory's own git steps", () => {
  const npm = { domain: 'registry.npmjs.org' }
  const codex = { domain: 'chatgpt.com', headers: { authorization: 'Bearer c' } }

  function gated(rules: EgressRule[] = [githubEgress('first'), codex, npm]) {
    const sent: EgressRule[][] = []
    const gate = githubGate(rules, async (inForce) => {
      sent.push(inForce())
    })
    return { gate, sent, rules }
  }

  it('takes the credential off and keeps every other rule, github.com among them, bare', () => {
    const rules = [githubEgress('first'), codex, npm]
    expect(withoutGithubCredential(rules)).toEqual([{ domain: 'github.com' }, codex, npm])
    expect(attachesGithubCredential(withoutGithubCredential(rules))).toBe(false)
    expect(attachesGithubCredential(rules)).toBe(true)
    expect(attachesGithubCredential([{ domain: 'github.com', headers: {} }])).toBe(false)
    expect(attachesGithubCredential([codex])).toBe(false)
  })

  it('holds no credential while nothing is in a git step', () => {
    const { gate } = gated()
    expect(gate.inForce()).toEqual([{ domain: 'github.com' }, codex, npm])
  })

  it('attaches the credential for the step and takes it off after', async () => {
    const { gate, sent } = gated()
    let during: EgressRule[] = []
    const answer = await gate.during(async () => {
      during = gate.inForce()
      return 'pushed'
    })
    expect(answer).toBe('pushed')
    expect(during).toEqual([githubEgress('first'), codex, npm])
    expect(sent).toEqual([during, [{ domain: 'github.com' }, codex, npm]])
  })

  it('takes the credential off after a step that failed, and rethrows', async () => {
    const { gate, sent } = gated()
    await expect(
      gate.during(async () => {
        throw new Error('push refused')
      }),
    ).rejects.toThrow('push refused')
    expect(attachesGithubCredential(sent.at(-1)!)).toBe(false)
    expect(attachesGithubCredential(gate.inForce())).toBe(false)
  })

  it('fails the step when the firewall refuses to take the credential off', async () => {
    const rules = [githubEgress('first'), npm]
    let calls = 0
    const gate = githubGate(rules, async () => {
      calls += 1
      if (calls === 2) throw new Error('firewall down')
    })
    await expect(gate.during(async () => 'ok')).rejects.toThrow('firewall down')
  })

  it('attaches a token given for one step, such as a push with workflows, and only for it', async () => {
    const { gate, sent } = gated()
    await gate.during(async () => {}, 'with-workflows')
    expect(sent[0]![0]).toEqual(githubEgress('with-workflows'))
    expect(attachesGithubCredential(sent[1]!)).toBe(false)
    await gate.during(async () => {})
    expect(sent[2]![0]).toEqual(githubEgress('first'))
  })

  it('keeps the credential on until the outer of two nested steps ends', async () => {
    const { gate, sent } = gated()
    await gate.during(async () => {
      await gate.during(async () => {})
      expect(attachesGithubCredential(gate.inForce())).toBe(true)
    })
    expect(sent.map(attachesGithubCredential)).toEqual([true, false])
  })

  it('attaches the token a renewal put in the rules while nothing held the gate', async () => {
    const { gate, rules } = gated()
    rules[0] = githubEgress('renewed')
    expect(attachesGithubCredential(gate.inForce())).toBe(false)
    await gate.during(async () => {
      expect(gate.inForce()[0]).toEqual(githubEgress('renewed'))
    })
  })
})
