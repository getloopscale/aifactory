// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  DoctorReport,
  RepositoriesView,
  RepositoryView,
  SetupReport,
  WebhookDeliveryView,
} from '../../shared/panel'
import { CopyProvider, LANGUAGE_KEY } from '../lib/copy'
import { en } from '../lib/copy/en'
import { ptBR } from '../lib/copy/pt-BR'

import { DELIVERY_WAIT_MS, Onboarding } from './Onboarding'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock('../lib/api', () => ({
  ...api,
  ApiError: class extends Error {
    status = 0
  },
}))

const repo = (fullName: string, enabled = false) =>
  ({ fullName, private: true, defaultBranch: 'main', reachable: true, enabled }) as RepositoryView
const view = (...repositories: RepositoryView[]): RepositoriesView => ({
  repositories,
  agents: [],
  installUrl: null,
  installations: [],
  owner: null,
  error: null,
})
const setupReady: SetupReport = { ready: true, items: [] }
const setupNot: SetupReport = {
  ready: false,
  items: [
    {
      id: 'app',
      label: 'GitHub App',
      status: 'missing',
      detail: 'The App is not installed',
      link: { label: 'Install it', href: 'https://github.com/apps/x' },
    },
  ],
}
const doctor = (status: 'blocked' | 'unknown' | 'ok'): DoctorReport => ({
  fullName: 'me/app',
  at: '2026-11-13T12:00:00.000Z',
  publishMode: null,
  items: [{ id: 'label', status, cause: 'The label thing', repair: 'Fix', canRepair: false }],
})

function serve(opts: {
  setup: SetupReport
  repos: RepositoriesView
  doctor?: DoctorReport
  knowledge?: string | null
  delivery?: () => WebhookDeliveryView
}) {
  api.get.mockImplementation((path: string) => {
    if (path === '/api/panel/setup') return Promise.resolve(opts.setup)
    if (path === '/api/panel/repositories') return Promise.resolve(opts.repos)
    if (path === '/api/panel/knowledge')
      return Promise.resolve({ repository: opts.knowledge ?? null })
    if (path.endsWith('/doctor')) return Promise.resolve(opts.doctor)
    if (path === '/api/panel/repositories/me/app/delivery')
      return Promise.resolve(opts.delivery?.() ?? { delivery: null })
    return Promise.reject(new Error(`unexpected ${path}`))
  })
}

const mount = () =>
  render(
    <MemoryRouter>
      <CopyProvider>
        <Onboarding />
      </CopyProvider>
    </MemoryRouter>,
  )
const current = () => document.querySelector('[aria-current="step"]')?.textContent ?? ''

beforeEach(() => {
  api.get.mockReset()
  api.put.mockReset()
  api.post.mockReset()
  window.localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the onboarding', () => {
  it('starts on step 1 with the text and link of what is not ready', async () => {
    serve({ setup: setupNot, repos: view(repo('me/app')) })
    mount()
    expect(await screen.findByText('The App is not installed')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Install it' }).getAttribute('href')).toBe(
      'https://github.com/apps/x',
    )
    expect(current()).toContain(en.onboarding.steps.connect)
  })

  it('goes to step 2 when setup is ready, and enables the repository that is picked', async () => {
    serve({ setup: setupReady, repos: view(repo('me/app'), repo('me/other')) })
    api.put.mockResolvedValue({})
    mount()
    const input = await screen.findByRole('textbox', { name: en.onboarding.choose.search })
    expect(current()).toContain(en.onboarding.steps.choose)
    fireEvent.change(input, { target: { value: 'oth' } })
    expect(screen.queryByText('me/app')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.onboarding.choose.pick }))
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/api/panel/repositories/me/other', { enabled: true }),
    )
  })

  it('does not offer the knowledge repository', async () => {
    serve({
      setup: setupReady,
      repos: view(repo('me/app'), repo('me/knowledge')),
      knowledge: 'me/knowledge',
    })
    mount()
    expect(await screen.findByText('me/app')).toBeTruthy()
    expect(screen.queryByText('me/knowledge')).toBeNull()
  })

  it('stays on step 3 without the first job while an item is blocked', async () => {
    serve({ setup: setupReady, repos: view(repo('me/app', true)), doctor: doctor('blocked') })
    mount()
    expect(await screen.findByText('The label thing')).toBeTruthy()
    expect(current()).toContain(en.onboarding.steps.enable)
    expect(screen.queryByRole('button', { name: en.onboarding.enable.firstJob })).toBeNull()
  })

  it('shows an item that could not be read as not read', async () => {
    serve({ setup: setupReady, repos: view(repo('me/app', true)), doctor: doctor('unknown') })
    mount()
    // Nothing blocked, so the test of the connection opens; the step before still says what was not read.
    fireEvent.click(
      await screen.findByRole('button', { name: new RegExp(en.onboarding.steps.enable) }),
    )
    expect(await screen.findByText(en.onboarding.enable.notRead)).toBeTruthy()
  })

  it('offers the first job once the test is skipped, and lets a done step be read again', async () => {
    serve({ setup: setupReady, repos: view(repo('me/app', true)), doctor: doctor('ok') })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: en.onboarding.verify.skip }))
    expect(await screen.findByText(en.onboarding.verify.skipped)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.onboarding.enable.firstJob })).toBeTruthy()
    expect(api.post).not.toHaveBeenCalled()
    expect(api.put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.onboarding.steps.choose) }))
    expect(await screen.findByText(en.onboarding.choose.chosen('me/app'))).toBeTruthy()
  })

  describe('the test of the connection', () => {
    const opened = Date.parse('2026-12-15T10:00:00.000Z')
    const setupWithWebhook: SetupReport = {
      ready: true,
      items: [
        { id: 'secret', label: 'Webhook secret', status: 'ok', detail: 'Set.' },
        {
          id: 'events',
          label: 'Webhook events',
          status: 'warn',
          detail: 'The App does not subscribe to issue_comment.',
        },
        { id: 'sandbox', label: 'Sandbox', status: 'ok', detail: 'Docker answers.' },
      ],
    }
    const at = (ms: number) => ({
      delivery: { event: 'issues', receivedAt: new Date(ms).toISOString() },
    })

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.setSystemTime(opened)
    })

    it('opens after the repository is enabled and polls the deliveries of that repository', async () => {
      serve({ setup: setupReady, repos: view(repo('me/app', true)), doctor: doctor('ok') })
      mount()
      expect(await screen.findByText(en.onboarding.verify.about('me/app'))).toBeTruthy()
      expect(current()).toContain(en.onboarding.steps.verify)
      await waitFor(() =>
        expect(api.get).toHaveBeenCalledWith('/api/panel/repositories/me/app/delivery'),
      )
    })

    it('marks the connection verified with the event and its time once a newer delivery arrives', async () => {
      let answer = at(opened - 3_600_000)
      serve({
        setup: setupReady,
        repos: view(repo('me/app', true)),
        doctor: doctor('ok'),
        delivery: () => answer,
      })
      mount()
      await screen.findByText(en.onboarding.verify.waiting)
      // A delivery older than the step proves nothing about the webhook now.
      await waitFor(() =>
        expect(api.get).toHaveBeenCalledWith('/api/panel/repositories/me/app/delivery'),
      )
      expect(screen.queryByText(en.onboarding.verify.verified)).toBeNull()
      answer = at(opened + 5_000)
      vi.advanceTimersByTime(15_000)
      expect(await screen.findByText(en.onboarding.verify.verified)).toBeTruthy()
      expect(
        screen.getByText(en.onboarding.verify.received('issues', en.time.secondsAgo(10))),
      ).toBeTruthy()
      expect(screen.getByRole('button', { name: en.onboarding.enable.firstJob })).toBeTruthy()
      expect(
        document.querySelectorAll('[data-slot="stepper-step"][data-state="done"]').length,
      ).toBe(4)
    })

    it('says what to do while nothing arrives, and what to check after the wait', async () => {
      serve({ setup: setupWithWebhook, repos: view(repo('me/app', true)), doctor: doctor('ok') })
      mount()
      expect(await screen.findByText(en.onboarding.verify.about('me/app'))).toBeTruthy()
      expect(screen.queryByText(en.onboarding.verify.late)).toBeNull()
      vi.advanceTimersByTime(DELIVERY_WAIT_MS)
      expect(await screen.findByText(en.onboarding.verify.late)).toBeTruthy()
      expect(screen.getByText(en.onboarding.verify.secret)).toBeTruthy()
      expect(screen.getByText(en.onboarding.verify.events)).toBeTruthy()
      expect(screen.getByText('The App does not subscribe to issue_comment.')).toBeTruthy()
      expect(screen.getByText('Webhook secret')).toBeTruthy()
      expect(screen.queryByText('Sandbox')).toBeNull()
      expect(screen.queryByText(en.onboarding.verify.verified)).toBeNull()
      expect(screen.queryByRole('button', { name: en.onboarding.enable.firstJob })).toBeNull()
      expect(api.post).not.toHaveBeenCalled()
      expect(api.put).not.toHaveBeenCalled()
    })
  })

  it('marks no step as done while the connection to GitHub is still being checked', async () => {
    api.get.mockImplementation((path: string) => {
      if (path === '/api/panel/setup') return new Promise(() => {})
      if (path === '/api/panel/repositories') return Promise.resolve(view(repo('me/app', true)))
      if (path === '/api/panel/knowledge') return Promise.resolve({ repository: null })
      return Promise.resolve(doctor('ok'))
    })
    mount()
    await screen.findByText(en.onboarding.connect.loading)
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/panel/repositories'))
    await new Promise((r) => setTimeout(r, 20))
    expect(document.querySelectorAll('[data-slot="stepper-step"][data-state="done"]').length).toBe(
      0,
    )
    expect(current()).toContain(en.onboarding.steps.connect)
  })

  it.each([
    ['en', en],
    ['pt-BR', ptBR],
  ] as const)('names the visibility of a repository in %s', async (language, copy) => {
    window.localStorage.setItem(LANGUAGE_KEY, language)
    serve({
      setup: setupReady,
      repos: view(repo('me/app'), { ...repo('me/open'), private: false }),
    })
    mount()
    await screen.findByText('me/app')
    expect(screen.getByText(copy.onboarding.choose.private)).toBeTruthy()
    expect(screen.getByText(copy.onboarding.choose.public)).toBeTruthy()
  })

  it.each([
    ['en', en],
    ['pt-BR', ptBR],
  ] as const)('says the state of each step to a screen reader in %s', async (language, copy) => {
    window.localStorage.setItem(LANGUAGE_KEY, language)
    serve({ setup: setupReady, repos: view(repo('me/app')) })
    mount()
    await screen.findByRole('textbox', { name: copy.onboarding.choose.search })
    const steps = [...document.querySelectorAll('[data-slot="stepper-label"]')].map(
      (el) => el.textContent,
    )
    expect(steps[0]).toContain(copy.onboarding.stepState.done)
    expect(steps[2]).toContain(copy.onboarding.stepState.pending)
  })

  it.each([
    ['en', en],
    ['pt-BR', ptBR],
  ] as const)('writes the step titles in %s', async (language, copy) => {
    window.localStorage.setItem(LANGUAGE_KEY, language)
    serve({ setup: setupNot, repos: view() })
    mount()
    await screen.findByText(copy.onboarding.connect.about)
    for (const title of Object.values(copy.onboarding.steps)) {
      expect(screen.getAllByText(title).length).toBeGreaterThan(0)
    }
  })
})
