// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SAMPLE_RUN, sampleLength } from '../../shared/sample-run'
import { en } from '../lib/copy/en'
import SamplePage, { STEP_MS } from './page'

const fetchSpy = vi.fn(async () => new Response('{}', { status: 500 }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchSpy)
  vi.stubGlobal(
    'EventSource',
    vi.fn(() => {
      throw new Error('the sample opens no stream')
    }),
  )
  vi.stubGlobal(
    'WebSocket',
    vi.fn(() => {
      throw new Error('the sample opens no socket')
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  fetchSpy.mockClear()
})

function renderSample() {
  render(
    <MemoryRouter>
      <SamplePage />
    </MemoryRouter>,
  )
}

const shownStages = () =>
  [...document.querySelectorAll('ol li[data-stage]')].map((li) => li.getAttribute('data-stage'))

/** Moves the replay on by `steps` stages: each stage's timer is set once the one before it has shown. */
function advance(steps = 1) {
  for (let i = 0; i < steps; i++)
    act(() => {
      vi.advanceTimersByTime(STEP_MS)
    })
}

describe('the sample replay (#1107)', () => {
  it('takes the task through every recorded stage in order', () => {
    renderSample()
    const recorded = SAMPLE_RUN.steps.map((s) => s.stage)
    expect(shownStages()).toEqual(recorded.slice(0, 1))
    for (let step = 1; step < sampleLength(); step++) {
      advance()
      expect(shownStages()).toEqual(recorded.slice(0, step + 1))
      expect(screen.getByText(en.sample.progress(step + 1, sampleLength()))).toBeDefined()
    }
    // It ends at the release and stays there.
    advance(3)
    expect(shownStages()).toEqual(recorded)
    expect(screen.getByRole('link', { name: en.task.pullRequest }).getAttribute('href')).toBe(
      SAMPLE_RUN.pullRequestUrl,
    )
    const release = SAMPLE_RUN.deliveries.find((d) => d.kind === 'release')!
    expect(screen.getByRole('link', { name: en.task.release(release.tag) })).toBeDefined()
  })

  it('shows the plan, the checks and the review at the points the run recorded them', () => {
    renderSample()
    expect(screen.getByText(en.planSection.none)).toBeDefined()
    expect(screen.getByText(en.task.noChecks)).toBeDefined()
    expect(screen.getByText(en.task.notReviewed)).toBeDefined()
    expect(screen.queryByRole('link', { name: en.task.pullRequest })).toBeNull()

    advance(2) // plan
    expect(screen.queryByText(en.planSection.none)).toBeNull()
    expect(screen.getByText(SAMPLE_RUN.plan.files[0]!.path)).toBeDefined()

    advance(3) // verify
    expect(screen.queryByText(en.task.noChecks)).toBeNull()
    expect(screen.getAllByText(SAMPLE_RUN.checks.runs[0]!.command).length).toBeGreaterThan(0)

    advance() // review
    expect(screen.getByText(SAMPLE_RUN.reviews[0]!.summary)).toBeDefined()
  })

  it('shows the time the public record gives a stage, says so when it gives none, and names each source', () => {
    renderSample()
    advance(sampleLength())
    const items = [...document.querySelectorAll('ol li[data-stage]')]
    SAMPLE_RUN.steps.forEach((step, i) => {
      const text = items[i]!.textContent ?? ''
      if (step.at === null) expect(text).toContain(en.sample.undated)
      else expect(text).toContain(en.sample.at(step.at.slice(11, 16)))
      expect(text).toContain(en.sample.from(step.source))
    })
  })

  it('is marked as a sample at every step, and offers no action on a real task', () => {
    renderSample()
    for (let step = 0; step < sampleLength(); step++) {
      expect(screen.getByText(en.sample.notice)).toBeDefined()
      expect(screen.getByText(en.sample.badge)).toBeDefined()
      expect(
        screen.getByRole('heading', { level: 1, name: en.sample.title(SAMPLE_RUN.task.title) }),
      ).toBeDefined()
      const buttons = screen.getAllByRole('button').map((b) => b.textContent)
      const allowed: string[] = [en.sample.play, en.sample.pause, en.sample.next, en.sample.restart]
      expect(buttons.filter((name) => !allowed.includes(name ?? ''))).toEqual([])
      expect(screen.queryByRole('textbox')).toBeNull()
      advance()
    }
  })

  it('calls nothing: no agent, no sandbox, no GitHub and no task is asked or written', () => {
    renderSample()
    advance(sampleLength() + 2)
    fireEvent.click(screen.getByRole('button', { name: en.sample.restart }))
    advance(sampleLength())
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(EventSource).not.toHaveBeenCalled()
    expect(WebSocket).not.toHaveBeenCalled()
  })

  it('pauses, steps by hand and starts over', () => {
    renderSample()
    fireEvent.click(screen.getByRole('button', { name: en.sample.pause }))
    advance(4)
    expect(shownStages()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.sample.next }))
    expect(shownStages()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: en.sample.restart }))
    expect(shownStages()).toHaveLength(1)
    advance()
    expect(shownStages()).toHaveLength(2)
    expect(within(screen.getByTestId('sample-stage')).getByText(/./)).toBeDefined()
  })
})
