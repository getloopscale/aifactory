// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { KnowledgeStatus } from '../../shared/knowledge'
import { en } from '../lib/copy/en'

import { KnowledgeRepository } from './KnowledgeRepository'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock('../lib/api', () => api)

const none: KnowledgeStatus = {
  repository: null,
  branch: null,
  readBranch: null,
  memoryBranch: 'factory-memory',
  knowledgeSha: null,
  memorySha: null,
  okfProblems: [],
  syncedAt: null,
  error: null,
  errorAt: null,
  pendingNotes: 0,
  writtenNotes: 0,
}
const chosen: KnowledgeStatus = {
  ...none,
  repository: 'me/kb',
  readBranch: 'main',
  knowledgeSha: 'abcdef1234567890abcdef1234567890abcdef12',
  syncedAt: '2026-11-06T12:00:00.000Z',
}

const noGaps = { gaps: [], candidates: [] }

function serve(status: KnowledgeStatus, gaps: unknown = noGaps) {
  api.get.mockImplementation(async (path: string) =>
    path === '/api/panel/knowledge/gaps'
      ? gaps
      : path === '/api/panel/repositories'
        ? {
            repositories: [
              { fullName: 'me/kb', reachable: true },
              { fullName: 'me/gone', reachable: false },
            ],
          }
        : status,
  )
}

beforeEach(() => {
  api.get.mockReset()
  api.post.mockReset()
  api.put.mockReset()
})
afterEach(cleanup)

const mount = () => {
  const onChanged = vi.fn()
  render(<KnowledgeRepository onChanged={onChanged} />)
  return onChanged
}

describe('choosing the knowledge base in the panel', () => {
  it('saves nothing and takes no typing before the status answered', async () => {
    api.get.mockImplementation((path: string) =>
      path === '/api/panel/knowledge' ? new Promise(() => undefined) : Promise.resolve(noGaps),
    )
    mount()
    const save = screen.getByRole('button', { name: en.knowledge.save }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(
      (screen.getByRole('textbox', { name: en.knowledge.rulesBranch }) as HTMLInputElement)
        .disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('combobox', { name: en.knowledge.repositoryLabel }) as HTMLSelectElement)
        .disabled,
    ).toBe(true)
    fireEvent.click(save)
    expect(api.put).not.toHaveBeenCalled()
  })

  it('stays disabled when the status failed to load, so it never clears the choice', async () => {
    api.get.mockImplementation((path: string) =>
      path === '/api/panel/knowledge'
        ? Promise.reject(new Error('the panel is down'))
        : Promise.resolve(noGaps),
    )
    mount()
    expect(await screen.findByRole('alert')).toBeTruthy()
    const save = screen.getByRole('button', { name: en.knowledge.save }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(api.put).not.toHaveBeenCalled()
  })

  it('offers the repositories the App reaches, and saves the one chosen with the default branch', async () => {
    serve(none)
    api.put.mockResolvedValueOnce(chosen)
    const onChanged = mount()
    const select = await screen.findByRole('combobox', {
      name: en.knowledge.repositoryLabel,
    })
    await screen.findByRole('option', { name: 'me/kb' })
    expect(screen.queryByRole('option', { name: 'me/gone' })).toBeNull()

    fireEvent.change(select, { target: { value: 'me/kb' } })
    fireEvent.click(screen.getByRole('button', { name: en.knowledge.save }))

    expect(await screen.findByText('main @ abcdef1')).toBeTruthy()
    expect(api.put).toHaveBeenCalledWith('/api/panel/knowledge', {
      repository: 'me/kb',
      branch: null,
    })
    expect(onChanged).toHaveBeenCalled()
  })

  it('says why the factory refused the repository', async () => {
    serve(none)
    api.put.mockRejectedValueOnce(new Error('me/kb has no branch rules'))
    mount()
    await screen.findByRole('option', { name: 'me/kb' })
    fireEvent.change(screen.getByRole('combobox', { name: en.knowledge.repositoryLabel }), {
      target: { value: 'me/kb' },
    })
    fireEvent.change(screen.getByRole('textbox', { name: en.knowledge.rulesBranch }), {
      target: { value: 'rules' },
    })
    fireEvent.click(screen.getByRole('button', { name: en.knowledge.save }))

    expect((await screen.findByRole('alert')).textContent).toBe('me/kb has no branch rules')
    expect(api.put).toHaveBeenCalledWith('/api/panel/knowledge', {
      repository: 'me/kb',
      branch: 'rules',
    })
  })

  it('lists what does not conform to OKF, says the agents read it anyway, and offers the structure', async () => {
    serve({
      ...chosen,
      okfProblems: [
        'index.md is missing at the root',
        'a.md has no front matter',
        '3',
        '4',
        '5',
        '6',
      ],
    })
    api.post.mockResolvedValueOnce({ url: 'https://github.com/me/kb/pull/3' })
    mount()

    expect((await screen.findByText(en.knowledge.notOkf)).textContent).toBe(en.knowledge.notOkf)
    expect(screen.getByText('a.md has no front matter')).toBeTruthy()
    expect(screen.queryByText('6')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: en.knowledge.propose }))

    const link = await screen.findByRole('link', { name: 'https://github.com/me/kb/pull/3' })
    expect(link.getAttribute('href')).toBe('https://github.com/me/kb/pull/3')
    expect(api.post).toHaveBeenCalledWith('/api/panel/knowledge/template')
  })

  it('offers nothing to propose when the repository conforms', async () => {
    serve(chosen)
    mount()
    await screen.findByText(/me\/kb/)
    expect(screen.queryByRole('button', { name: en.knowledge.propose })).toBeNull()
  })

  it('shows a failed sync and that the agents keep the last good commit', async () => {
    serve({ ...chosen, error: 'GitHub answered 401', errorAt: '2026-11-06T12:01:00.000Z' })
    mount()
    expect((await screen.findByText(/GitHub answered 401/)).textContent).toContain(
      en.knowledge.failure('GitHub answered 401', '').split(' (')[0],
    )
  })
})

describe('knowledge gaps', () => {
  const gap = {
    id: 4,
    repository: 'me/app',
    question: 'does this project use named or default exports?',
    tasks: [
      { taskId: 1, issueNumber: 11, role: 'builder' },
      { taskId: 2, issueNumber: 12, role: 'builder' },
    ],
  }
  const candidate = {
    id: 9,
    repository: 'me/app',
    issueNumber: 20,
    taskId: 3,
    question: 'which date library?',
    answer: 'date-fns',
  }

  it('lists the open gaps with the tasks that asked and the answers that may be rules', async () => {
    serve(chosen, { gaps: [gap], candidates: [candidate] })
    mount()
    expect(await screen.findByText(/named or default exports/)).toBeTruthy()
    expect(screen.getByText('#11')).toBeTruthy()
    expect(screen.getByText('#12')).toBeTruthy()
    expect(screen.getByText('date-fns')).toBeTruthy()
  })

  it('marks a gap answered and takes it out of the list', async () => {
    serve(chosen, { gaps: [gap], candidates: [] })
    api.post.mockResolvedValue({ ok: true })
    mount()
    fireEvent.click(await screen.findByText(en.knowledge.markAnswered))
    expect(api.post).toHaveBeenCalledWith('/api/panel/knowledge/gaps', {
      id: 4,
      status: 'answered',
    })
    await waitFor(() => expect(screen.queryByText(/named or default exports/)).toBeNull())
  })

  it('dismisses a gap', async () => {
    serve(chosen, { gaps: [gap], candidates: [] })
    api.post.mockResolvedValue({ ok: true })
    mount()
    fireEvent.click(await screen.findByText(en.knowledge.dismiss))
    expect(api.post).toHaveBeenCalledWith('/api/panel/knowledge/gaps', {
      id: 4,
      status: 'dismissed',
    })
  })
})
