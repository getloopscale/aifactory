// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CopyProvider, LANGUAGE_KEY } from '../lib/copy'
import { en } from '../lib/copy/en'
import { ptBR } from '../lib/copy/pt-BR'

import Page from './page'

/** Answers the status read with `status`, or fails it when `status` is a number. */
function serveStatus(status: { configured: boolean } | number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit = {}) => {
      if ((init.method ?? 'GET') !== 'GET')
        return new Response(JSON.stringify({ message: 'wrong token' }), { status: 401 })
      return typeof status === 'number'
        ? new Response(JSON.stringify({ message: 'down' }), { status })
        : new Response(JSON.stringify(status), { status: 200 })
    }),
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('the login page', () => {
  it('says the panel has no token configured, naming both variables, before anything is typed', async () => {
    serveStatus({ configured: false })
    render(<Page />)
    const status = await screen.findByRole('status')
    expect(status.textContent).toBe(en.login.notConfigured)
    expect(status.textContent).toContain('FACTORY_PANEL_TOKEN')
    expect(status.textContent).toContain('FACTORY_PANEL_SECRET')
    expect(screen.queryByLabelText(en.login.token)).toBeNull()
  })

  it('shows the form when sign-in is configured, and a refused token as an error', async () => {
    serveStatus({ configured: true })
    render(<Page />)
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/panel/login', expect.anything()))
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(screen.getByLabelText(en.login.token), { target: { value: 'guess' } })
    fireEvent.click(screen.getByRole('button', { name: en.login.submit }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('wrong token'))
  })

  it('says the status could not be read and still lets a token be sent', async () => {
    serveStatus(500)
    render(<Page />)
    expect((await screen.findByRole('status')).textContent).toBe(en.login.statusFailed)
    fireEvent.change(screen.getByLabelText(en.login.token), { target: { value: 'guess' } })
    const button = screen.getByRole('button', { name: en.login.submit }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
  })
})

describe('the login page in Portuguese', () => {
  it('labels its button and its field in Portuguese', () => {
    serveStatus({ configured: true })
    window.localStorage.setItem(LANGUAGE_KEY, 'pt-BR')
    render(
      <CopyProvider>
        <Page />
      </CopyProvider>,
    )
    expect(screen.getByRole('button', { name: ptBR.login.submit })).toBeTruthy()
    expect(ptBR.login.submit).toBe('Entrar')
    expect(screen.getByLabelText(ptBR.login.token)).toBeTruthy()
  })

  it('explains the missing configuration in Portuguese', async () => {
    serveStatus({ configured: false })
    window.localStorage.setItem(LANGUAGE_KEY, 'pt-BR')
    render(
      <CopyProvider>
        <Page />
      </CopyProvider>,
    )
    expect((await screen.findByRole('status')).textContent).toBe(ptBR.login.notConfigured)
  })
})
