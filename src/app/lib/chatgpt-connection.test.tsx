// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useChatgptConnection } from './chatgpt-connection'

const api = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('./api', () => api)

afterEach(() => api.get.mockReset())

describe('the ChatGPT connection', () => {
  it('records a failed read without an unhandled rejection, and a recheck can still succeed', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      api.get.mockRejectedValueOnce(new Error('the panel is down'))
      const { result } = renderHook(() => useChatgptConnection('codex'))

      await waitFor(() => expect(result.current.error).toBe('the panel is down'))
      // A failed read says nothing about the subscription, so no notice is shown for it.
      expect(result.current.needsConnection).toBe(false)

      api.get.mockResolvedValueOnce({ connected: false })
      act(() => result.current.recheck())
      await waitFor(() => expect(result.current.needsConnection).toBe(true))
      expect(result.current.error).toBeUndefined()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('does not read the connection for another model', () => {
    renderHook(() => useChatgptConnection('openrouter'))
    expect(api.get).not.toHaveBeenCalled()
  })
})
