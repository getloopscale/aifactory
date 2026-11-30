// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ScorerRateView, ScorerVerdictView, SelfImprovementBoard } from '../../shared/panel'
import { CopyProvider, LANGUAGE_KEY } from '../lib/copy'
import { en } from '../lib/copy/en'

import Page from './page'

window.localStorage.setItem(LANGUAGE_KEY, 'en')
const render = (ui: ReactElement) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>, { wrapper: CopyProvider })

const c = en.selfImprovement

const EFFICIENCY_LABELS = [
  { label: 'efficient', score: 1, judged: true },
  { label: 'minor_waste', score: 0.75, judged: true },
  { label: 'significant_waste', score: 0.25, judged: true },
  { label: 'severely_wasteful', score: 0, judged: true },
  { label: 'insufficient_evidence', score: 0, judged: false },
]

const rate = (over: Partial<ScorerRateView> = {}): ScorerRateView => ({
  scorer: 'efficiency',
  title: 'Efficiency',
  role: 'builder',
  judged: 8,
  passed: 6,
  failed: 2,
  unclear: 1,
  waiting: 2,
  costUsd: 0.018,
  labels: EFFICIENCY_LABELS.map((label, at) => ({ ...label, count: [6, 0, 1, 1, 1][at] ?? 0 })),
  days: [
    { day: '2026-11-29', judged: 3, passed: 2 },
    { day: '2026-11-30', judged: 5, passed: 4 },
  ],
  ...over,
})

const verdict = (over: Partial<ScorerVerdictView> = {}): ScorerVerdictView => ({
  id: 1,
  scorer: 'efficiency',
  title: 'Efficiency',
  role: 'builder',
  result: 'failed',
  label: 'severely_wasteful',
  score: 0,
  reason: 'It ran the same failing command nine times.',
  cause: 'Nothing tells it to stop after a repeated failure.',
  taskId: 77,
  repository: 'getloopscale/aifactory',
  issueNumber: 906,
  createdAt: new Date().toISOString(),
  harness: 'claude-code',
  model: 'model-x',
  durationMs: 88_000,
  passCostUsd: 0.42,
  costUsd: 0.002,
  proposalIssue: null,
  ...over,
})

const board = (over: Partial<SelfImprovementBoard> = {}): SelfImprovementBoard => ({
  mode: 'trial',
  sample: 10,
  judgeModel: 'judge/model',
  repository: 'getloopscale/aifactory',
  limits: {
    due: 10,
    min: 3,
    ageDays: 7,
    settleMinutes: 30,
    windowDays: 7,
    passingScore: 0.5,
    perPass: 10,
  },
  funnel: { passes: 120, pairs: 200, sampled: 20, judged: 9, pending: 11 },
  lastVerdictAt: new Date().toISOString(),
  rules: [
    {
      scorer: 'efficiency',
      title: 'Efficiency',
      roles: ['builder', 'merger'],
      needsIssue: false,
      labels: EFFICIENCY_LABELS.map((label) => ({
        ...label,
        passes: label.judged && label.score >= 0.5,
      })),
    },
    {
      scorer: 'verbosity',
      title: 'Verbosity',
      roles: ['reviewer'],
      needsIssue: false,
      labels: [{ label: 'concise', score: 1, judged: true, passes: true }],
    },
  ],
  rates: [
    rate(),
    rate({
      scorer: 'verbosity',
      title: 'Verbosity',
      role: 'reviewer',
      judged: 0,
      passed: 0,
      failed: 0,
      unclear: 0,
      waiting: 0,
      costUsd: 0,
      labels: [{ label: 'concise', score: 1, judged: true, count: 0 }],
      days: [
        { day: '2026-11-29', judged: 0, passed: 0 },
        { day: '2026-11-30', judged: 0, passed: 0 },
      ],
    }),
  ],
  verdicts: [],
  proposals: [],
  ...over,
})

const answer = (data: SelfImprovementBoard) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(data), { status: 200 })),
  )

const card = (title: string) => {
  const button = screen.getByRole('button', { name: new RegExp(`^${title}`) })
  if (!button.parentElement) throw new Error(`the card ${title} has no parent`)
  return { button, all: within(button.parentElement) }
}

const rowsOfTable = () => within(screen.getByRole('table')).getAllByRole('row')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the self-improvement page', () => {
  it('says how it is set and what the last 30 days add up to', async () => {
    answer(board())
    render(<Page />)
    expect(await screen.findByText(c.modes.trial, { selector: 'span.font-medium' })).toBeDefined()
    expect(screen.getByText(c.setLine({ sample: 10, model: 'judge/model' }))).toBeDefined()
    const stats = within(screen.getByLabelText(c.heading))
    expect(stats.getByText(c.stats.judgedNote(1))).toBeDefined()
    expect(stats.getByText('75%')).toBeDefined()
    expect(stats.getByText(c.stats.rateNote(6, 8))).toBeDefined()
    expect(stats.getByText('$0.018')).toBeDefined()
    expect(stats.getByText(c.stats.costNote('$0.002'))).toBeDefined()
  })

  it('shows the cycle as steps, with what is left to judge', async () => {
    answer(board())
    render(<Page />)
    const cycle = within(await screen.findByRole('list', { name: c.cycle.title(7) }))
    const steps = cycle.getAllByRole('listitem').map((li) => li.textContent)
    expect(steps[0]).toContain('120')
    expect(steps[1]).toContain(c.cycle.sampledAbout(200, 10))
    expect(steps[2]).toContain(c.cycle.judgedAbout(11, 10))
    expect(steps[3]).toContain(`${c.cycle.failed}2`)
    expect(steps[4]).toContain(`${c.cycle.proposed}0`)
  })

  it('gives each scorer a card with its rate, each agent and the failures that wait', async () => {
    answer(board())
    render(<Page />)
    await screen.findByRole('list', { name: c.cycle.title(7) })
    const efficiency = card(c.scorers.efficiency ?? '')
    expect(efficiency.button.textContent).toContain('75%')
    expect(efficiency.all.getByText(`75% · ${c.judgedCount(8)}`)).toBeDefined()
    expect(efficiency.all.getByText(c.waitingOf(2, 10))).toBeDefined()
    expect(
      efficiency.all.getByRole('img', {
        name: c.distribution(
          'Efficient 6, Significant waste 1, Severely wasteful 1, Not enough evidence 1',
        ),
      }),
    ).toBeDefined()
    const verbosity = card(c.scorers.verbosity ?? '')
    expect(verbosity.all.getAllByText(c.noneJudged)).toHaveLength(2)
    expect(verbosity.all.queryByText(/failures to a proposal/)).toBeNull()
    expect(card(c.all).button.textContent).toContain('75%')
  })

  it('lists every verdict and opens what the judge saw, its cause, its task and its proposal', async () => {
    answer(
      board({
        verdicts: [
          verdict({ proposalIssue: 1200 }),
          verdict({ id: 2, result: 'passed', label: 'efficient', score: 1, cause: null }),
        ],
      }),
    )
    render(<Page />)
    await screen.findByRole('table')
    const rows = rowsOfTable()
    expect(rows).toHaveLength(3)
    expect(rows[1]?.textContent).toContain(`#906 · ${c.roles.builder}`)
    expect(rows[1]?.textContent).toContain(c.results.failed)
    expect(rows[1]?.textContent).toContain(c.labels.severely_wasteful)
    expect(rows[1]?.textContent).toContain('0.00')
    expect(rows[1]?.textContent).toContain('1m 28s')
    expect(rows[1]?.textContent).toContain('$0.002')
    expect(screen.queryByText('It ran the same failing command nine times.')).toBeNull()

    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: c.showDetails }))
    expect(screen.getByText('It ran the same failing command nine times.')).toBeDefined()
    expect(screen.getByText('Nothing tells it to stop after a repeated failure.')).toBeDefined()
    expect(screen.getByRole('link', { name: c.openTask }).getAttribute('href')).toBe('/tasks/77')
    expect(screen.getByRole('link', { name: c.covered(1200) }).getAttribute('href')).toBe(
      'https://github.com/getloopscale/aifactory/issues/1200',
    )

    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: c.showDetails }))
    expect(screen.queryByText('It ran the same failing command nine times.')).toBeNull()
  })

  it('filters the verdicts by result and by the scorer picked', async () => {
    answer(
      board({
        verdicts: [
          verdict(),
          verdict({ id: 2, result: 'passed', label: 'efficient', score: 1 }),
          verdict({ id: 3, result: 'error', label: '', score: null, costUsd: null }),
          verdict({
            id: 4,
            scorer: 'verbosity',
            title: 'Verbosity',
            role: 'reviewer',
            result: 'unclear',
            label: 'insufficient_evidence',
          }),
        ],
      }),
    )
    render(<Page />)
    await screen.findByRole('table')
    expect(rowsOfTable()).toHaveLength(5)
    const filters = within(screen.getByRole('group', { name: c.filters.label }))

    fireEvent.click(filters.getByRole('button', { name: new RegExp(`^${c.filters.failed}\\s*1$`) }))
    expect(rowsOfTable()).toHaveLength(2)

    // An answer that did not read is shown with the ones the judge could not tell.
    fireEvent.click(
      filters.getByRole('button', { name: new RegExp(`^${c.filters.unclear}\\s*2$`) }),
    )
    expect(rowsOfTable()).toHaveLength(3)
    expect(rowsOfTable()[1]?.textContent).toContain(c.results.error)

    fireEvent.click(card(c.scorers.verbosity ?? '').button)
    expect(rowsOfTable()).toHaveLength(2)
    fireEvent.click(filters.getByRole('button', { name: new RegExp(`^${c.filters.failed}\\s*0$`) }))
    expect(screen.getByText(c.noVerdictsFiltered)).toBeDefined()
  })

  it('says nothing was judged yet when there is no verdict at all', async () => {
    answer(board({ lastVerdictAt: null }))
    render(<Page />)
    expect(await screen.findByText(c.noVerdicts)).toBeDefined()
    expect(screen.getByText(c.stats.never)).toBeDefined()
  })

  it('names a scorer this build does not know as the server named it', async () => {
    answer(
      board({
        rules: [
          {
            scorer: 'later',
            title: 'Later Scorer',
            roles: ['builder'],
            needsIssue: false,
            labels: [],
          },
        ],
        rates: [rate({ scorer: 'later', title: 'Later Scorer' })],
        verdicts: [verdict({ scorer: 'later', title: 'Later Scorer', label: 'new_label' })],
      }),
    )
    render(<Page />)
    await screen.findByRole('table')
    expect(card('Later Scorer').button).toBeDefined()
    expect(rowsOfTable()[1]?.textContent).toContain('Later Scorer')
    expect(rowsOfTable()[1]?.textContent).toContain('new_label')
  })

  it('tells a trial proposal from a filed one, under its own tab', async () => {
    const proposal = {
      id: 1,
      scorer: 'efficiency',
      title: 'Efficiency',
      role: 'builder',
      mode: 'trial' as const,
      outcome: 'proposed' as const,
      reason: 'ten failures',
      issueNumber: null,
      verdicts: 10,
      passRate: 0.4,
      createdAt: new Date().toISOString(),
    }
    answer(
      board({
        proposals: [proposal, { ...proposal, id: 2, mode: 'auto', issueNumber: 1300 }],
      }),
    )
    render(<Page />)
    fireEvent.click(
      await screen.findByRole('tab', { name: new RegExp(`^${c.tabs.proposals}\\s*2$`) }),
    )
    expect(screen.getByText(c.trialOnly)).toBeDefined()
    expect(screen.getByText(c.outcomes.proposed)).toBeDefined()
    expect(screen.getByRole('link', { name: c.issue(1300) }).getAttribute('href')).toBe(
      'https://github.com/getloopscale/aifactory/issues/1300',
    )
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('explains how the picked scorer judges, and asks for one when none is picked', async () => {
    answer(board())
    render(<Page />)
    fireEvent.click(await screen.findByRole('tab', { name: c.tabs.rules }))
    expect(screen.getByText(c.rules.pick)).toBeDefined()

    fireEvent.click(card(c.scorers.efficiency ?? '').button)
    expect(screen.getByText(c.assesses.efficiency ?? '')).toBeDefined()
    expect(screen.getByText(`${c.roles.builder}, ${c.roles.merger}`)).toBeDefined()
    expect(screen.getByText(c.rules.readsPass)).toBeDefined()
    const rows = rowsOfTable().map((row) => row.textContent)
    expect(rows[1]).toBe(`${c.labels.efficient}1.00${c.rules.pass}`)
    expect(rows[3]).toBe(`${c.labels.significant_waste}0.25${c.rules.fail}`)
    expect(rows[5]).toBe(`${c.labels.insufficient_evidence}–${c.rules.nothing}`)
    expect(
      screen.getByText(c.rules.thresholdsText({ due: 10, min: 3, ageDays: 7, passing: 0.5 })),
    ).toBeDefined()
  })

  it('shows the error of a board that could not be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'no board' }), { status: 500 })),
    )
    render(<Page />)
    expect(await screen.findByText(/no board|500/)).toBeDefined()
  })
})
