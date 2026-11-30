// @vitest-environment jsdom
import { cleanup, render as rtlRender, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SelfImprovementBoard } from '../../shared/panel'
import { CopyProvider, LANGUAGE_KEY } from '../lib/copy'
import { en } from '../lib/copy/en'
import Page, { percent } from './page'

window.localStorage.setItem(LANGUAGE_KEY, 'en')
const render = (ui: ReactElement) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>, { wrapper: CopyProvider })

const c = en.selfImprovement

const board = (over: Partial<SelfImprovementBoard> = {}): SelfImprovementBoard => ({
  mode: 'trial',
  sample: 10,
  judgeModel: 'judge/model',
  repository: 'getloopscale/aifactory',
  due: 10,
  rates: [
    {
      scorer: 'efficiency',
      title: 'Efficiency',
      role: 'builder',
      judged: 8,
      passed: 6,
      failed: 2,
      unclear: 1,
      waiting: 2,
    },
    {
      scorer: 'verbosity',
      title: 'Verbosity',
      role: 'reviewer',
      judged: 0,
      passed: 0,
      failed: 0,
      unclear: 0,
      waiting: 0,
    },
  ],
  failures: [],
  proposals: [],
  ...over,
})

const answer = (data: SelfImprovementBoard) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(data), { status: 200 })),
  )

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('percent', () => {
  it('is a whole percentage, and nothing when none was judged', () => {
    expect(percent(6, 8)).toBe('75%')
    expect(percent(0, 3)).toBe('0%')
    expect(percent(0, 0)).toBeUndefined()
  })
})

describe('the self-improvement page', () => {
  it('says how it is set and shows each scorer with its rate and the failures that wait', async () => {
    answer(board())
    render(<Page />)
    expect(
      await screen.findByText(
        `${c.modes.trial} · each scorer judges 10% of the finished passes · judge: judge/model`,
      ),
    ).toBeDefined()
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(within(rows[1]!).getByText('Efficiency')).toBeDefined()
    expect(within(rows[1]!).getByText('75%')).toBeDefined()
    expect(within(rows[1]!).getByText('2 of 10')).toBeDefined()
    expect(within(rows[1]!).getByTitle(c.unclear(1))).toBeDefined()
    expect(within(rows[2]!).getByText(c.noneJudged)).toBeDefined()
    expect(within(rows[2]!).getByText('Verbosity')).toBeDefined()
    expect(screen.getByText(c.noFailures)).toBeDefined()
    expect(screen.getByText(c.noProposals)).toBeDefined()
  })

  it('shows a failed verdict with what the judge saw, its cause, its task and its proposal', async () => {
    answer(
      board({
        failures: [
          {
            id: 4,
            scorer: 'efficiency',
            title: 'Efficiency',
            role: 'builder',
            label: 'significant_waste',
            reason: 'Read a.ts five times [3].',
            cause: 'No rule against it.',
            taskId: 12,
            repository: 'o/r',
            issueNumber: 30,
            createdAt: new Date().toISOString(),
            proposalIssue: 71,
          },
        ],
      }),
    )
    render(<Page />)
    const list = await screen.findByRole('list', { name: c.failures })
    expect(within(list).getByText('Efficiency · significant_waste')).toBeDefined()
    expect(
      within(list).getByText(/Read a\.ts five times \[3\]\.\s+Likely cause: No rule/),
    ).toBeDefined()
    expect(within(list).getByRole('link', { name: 'o/r#30' }).getAttribute('href')).toBe(
      '/tasks/12',
    )
    expect(
      within(list)
        .getByRole('link', { name: c.covered(71) })
        .getAttribute('href'),
    ).toBe('https://github.com/getloopscale/aifactory/issues/71')
  })

  it('names a scorer this build does not know as the server named it', async () => {
    answer(
      board({
        rates: [
          {
            scorer: 'code_quality',
            title: 'Code quality',
            role: 'builder',
            judged: 1,
            passed: 1,
            failed: 0,
            unclear: 0,
            waiting: 0,
          },
        ],
      }),
    )
    render(<Page />)
    expect(await screen.findByText('Code quality')).toBeDefined()
  })

  it('tells a trial proposal from a filed one', async () => {
    const proposal = {
      scorer: 'efficiency',
      title: 'Efficiency',
      role: 'builder',
      outcome: 'proposed' as const,
      reason: 'would file: something',
      verdicts: 10,
      passRate: 0.5,
      createdAt: new Date().toISOString(),
    }
    answer(
      board({
        proposals: [
          { ...proposal, id: 2, mode: 'auto', issueNumber: 71, reason: 'filed: something' },
          { ...proposal, id: 1, mode: 'trial', issueNumber: null },
        ],
      }),
    )
    render(<Page />)
    const list = await screen.findByRole('list', { name: c.proposals })
    expect(within(list).getByText(`${c.issue(71)} · ${c.outcomes.proposed}`)).toBeDefined()
    expect(within(list).getByText(c.trialOnly)).toBeDefined()
    expect(within(list).getAllByRole('link')).toHaveLength(1)
  })
})
