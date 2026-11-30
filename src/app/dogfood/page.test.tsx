// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DogfoodBoard, DogfoodRoundView } from '../../shared/panel'
import { CopyProvider, LANGUAGE_KEY } from '../lib/copy'
import { en } from '../lib/copy/en'
import Page from './page'

window.localStorage.setItem(LANGUAGE_KEY, 'en')
const render = (ui: ReactElement) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>, { wrapper: CopyProvider })

const c = en.dogfood

const round = (over: Partial<DogfoodRoundView>): DogfoodRoundView => ({
  id: 1,
  tag: 'v1.0.0',
  sha: 'abc',
  mode: 'auto',
  state: 'found',
  skippedTags: [],
  startedAt: new Date().toISOString(),
  endedAt: null,
  journeys: [],
  findings: [],
  ...over,
})

const serve = (board: Partial<DogfoodBoard>) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ repository: 'o/factory', mode: 'auto', staging: true, rounds: [], ...board }),
    ),
  )

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the dogfooding board', () => {
  it('says no round has run when there is none', async () => {
    serve({})
    render(<Page />)

    expect(await screen.findByText(c.empty)).toBeTruthy()
    expect(screen.queryByText(c.off)).toBeNull()
    expect(screen.queryByText(c.noStaging)).toBeNull()
  })

  it.each([
    ['it is off', { mode: 'off' as const }, c.off],
    ['no staging is set', { staging: false }, c.noStaging],
  ])('says why no round starts when %s', async (_name, board, text) => {
    serve(board)
    render(<Page />)

    expect(await screen.findByText(text)).toBeTruthy()
  })

  it('shows the newest round with its journeys, what each must see, and its findings', async () => {
    serve({
      rounds: [
        round({
          id: 2,
          tag: 'v1.1.0',
          skippedTags: ['v1.0.1'],
          journeys: [
            { journey: 'release', state: 'failed', oracle: 'A tag appears.', observed: 'No tag.' },
          ],
          findings: [
            {
              id: 7,
              source: 'release',
              title: 'The tag is missing',
              severity: 'high',
              state: 'filed',
              expected: 'A tag appears.',
              actual: 'No tag appears.',
              issueNumber: 41,
            },
          ],
        }),
        round({ id: 1, tag: 'v1.0.0', state: 'passed' }),
      ],
    })
    render(<Page />)

    const journeys = within(await screen.findByRole('list', { name: c.journeys }))
    expect(journeys.getByText('release')).toBeTruthy()
    expect(journeys.getByText(c.journeyStates.failed)).toBeTruthy()
    expect(journeys.getByText(/Must see: A tag appears\.\s+Seen: No tag\./)).toBeTruthy()
    expect(screen.getByText(c.skipped('v1.0.1'))).toBeTruthy()
    const finding = within(screen.getByRole('list', { name: c.findings })).getByRole('link')
    expect(finding.getAttribute('href')).toBe('https://github.com/o/factory/issues/41')
    expect(finding.textContent).toContain('The tag is missing')
    expect(finding.textContent).toContain(`${c.findingStates.filed} · ${c.severities.high}`)
  })

  it('shows another round when it is picked', async () => {
    serve({
      rounds: [
        round({ id: 2, tag: 'v1.1.0' }),
        round({
          id: 1,
          tag: 'v1.0.0',
          journeys: [
            { journey: 'send-work-back', state: 'passed', oracle: 'It runs.', observed: null },
          ],
        }),
      ],
    })
    render(<Page />)

    fireEvent.click(await screen.findByRole('button', { name: /v1\.0\.0/ }))

    expect(screen.getByText('send-work-back')).toBeTruthy()
    expect(screen.getByText(c.noFindings)).toBeTruthy()
  })
})
