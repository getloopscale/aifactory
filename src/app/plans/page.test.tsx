// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CopyProvider, LANGUAGE_KEY, type Language } from '../lib/copy'
import { en } from '../lib/copy/en'
import { ptBR } from '../lib/copy/pt-BR'

const served = vi.hoisted(() => ({
  repositories: [] as { fullName: string; enabled: boolean }[],
}))
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('../lib/api', () => api)
vi.mock('@getloopscale/loopzero/client', () => ({
  useAgent: () => ({ thread: [], status: 'idle', error: undefined, send: vi.fn(), reset: vi.fn() }),
}))
vi.mock('../lib/live', () => ({
  useResource: (path: string) => ({
    data: path.includes('repositories') ? { repositories: served.repositories } : { plans: [] },
    error: undefined,
    reload: () => {},
  }),
}))

import Page from './page'

beforeEach(() => {
  window.localStorage.clear()
  served.repositories = []
})
afterEach(cleanup)

const page = () => (
  <CopyProvider>
    <MemoryRouter>
      <Page />
    </MemoryRouter>
  </CopyProvider>
)

function show(language: Language) {
  window.localStorage.setItem(LANGUAGE_KEY, language)
  return render(page())
}

describe('the plans page', () => {
  it('has its heading in Portuguese', () => {
    show('pt-BR')
    expect(screen.getByRole('heading', { name: ptBR.plans.heading })).toBeDefined()
    expect(screen.getByText(ptBR.plans.none)).toBeDefined()
  })

  it('has its heading in English', () => {
    show('en')
    expect(screen.getByRole('heading', { name: en.plans.heading })).toBeDefined()
    expect(screen.getByText(en.plans.none)).toBeDefined()
  })
})

describe('the repository a plan is made for', () => {
  it('sends the repository the select shows once the chosen one is no longer enabled', async () => {
    served.repositories = [
      { fullName: 'o/first', enabled: true },
      { fullName: 'o/second', enabled: true },
    ]
    api.post.mockResolvedValue({ planId: 7 })
    const { rerender } = show('en')
    const select = screen.getByRole('combobox', { name: en.plans.repository }) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'o/second' } })
    expect(select.value).toBe('o/second')

    // A later refresh of the list says the owner disabled it.
    served.repositories = [
      { fullName: 'o/first', enabled: true },
      { fullName: 'o/second', enabled: false },
    ]
    rerender(page())
    expect(select.value).toBe('o/first')

    fireEvent.change(screen.getByPlaceholderText(en.plans.goalPlaceholder), {
      target: { value: 'Split the work into issues' },
    })
    fireEvent.click(screen.getByRole('button', { name: en.plans.make }))
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/api/panel/plans', {
        repository: 'o/first',
        goal: 'Split the work into issues',
      }),
    )
  })
})
