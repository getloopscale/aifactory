// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { announceChange, onStreamOpen, subscribe, useResource } from './live'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('announceChange', () => {
  it('makes every resource on the page read again now, even the ones that never poll fast', async () => {
    let served = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ n: ++served }))),
    )
    const { result } = renderHook(() =>
      useResource<{ n: number }>('/x', { stream: false, everyMs: 600_000 }),
    )
    await waitFor(() => expect(result.current.data).toEqual({ n: 1 }))

    act(() => announceChange())

    await waitFor(() => expect(result.current.data).toEqual({ n: 2 }))
  })

  it('stops reaching a resource that left the page', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const { unmount } = renderHook(() => useResource('/y', { stream: false, everyMs: 600_000 }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    unmount()
    announceChange()
    await new Promise((r) => setTimeout(r, 20))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('onStreamOpen', () => {
  it('fires each time the shared stream connects, and stops after its cleanup', () => {
    const sources: { onopen?: () => void; onmessage?: unknown; close: () => void }[] = []
    vi.stubGlobal(
      'EventSource',
      class {
        onopen?: () => void
        close() {}
        constructor() {
          sources.push(this)
        }
      },
    )
    const opened = vi.fn()
    const stop = onStreamOpen(opened)
    const leave = subscribe(() => {})
    sources[0]!.onopen?.()
    sources[0]!.onopen?.()
    expect(opened).toHaveBeenCalledTimes(2)
    stop()
    sources[0]!.onopen?.()
    expect(opened).toHaveBeenCalledTimes(2)
    leave()
  })
})

describe('useResource when its path changes', () => {
  function deferredFetch() {
    const pending = new Map<
      string,
      { resolve: (r: Response) => void; reject: (e: unknown) => void }
    >()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) =>
          new Promise<Response>((resolve, reject) => pending.set(url, { resolve, reject })),
      ),
    )
    return pending
  }
  const json = (value: unknown) => new Response(JSON.stringify(value))

  function mount() {
    return renderHook(
      ({ path }: { path: string }) =>
        useResource<{ task: string }>(path, { stream: false, everyMs: 600_000 }),
      { initialProps: { path: '/tasks/a' } },
    )
  }

  it('shows nothing of the first path while the second one loads', async () => {
    const pending = deferredFetch()
    const { result, rerender } = mount()
    await act(async () => pending.get('/tasks/a')!.resolve(json({ task: 'a' })))
    await waitFor(() => expect(result.current.data).toEqual({ task: 'a' }))

    rerender({ path: '/tasks/b' })

    expect(result.current.data).toBeUndefined()
    await act(async () => pending.get('/tasks/b')!.resolve(json({ task: 'b' })))
    await waitFor(() => expect(result.current.data).toEqual({ task: 'b' }))
  })

  it('drops a late answer for the first path', async () => {
    const pending = deferredFetch()
    const { result, rerender } = mount()
    rerender({ path: '/tasks/b' })
    await act(async () => pending.get('/tasks/b')!.resolve(json({ task: 'b' })))
    await waitFor(() => expect(result.current.data).toEqual({ task: 'b' }))

    await act(async () => pending.get('/tasks/a')!.resolve(json({ task: 'a' })))
    await new Promise((r) => setTimeout(r, 20))

    expect(result.current.data).toEqual({ task: 'b' })
  })

  it('drops a late error for the first path', async () => {
    const pending = deferredFetch()
    const { result, rerender } = mount()
    rerender({ path: '/tasks/b' })
    await act(async () => pending.get('/tasks/b')!.resolve(json({ task: 'b' })))
    await waitFor(() => expect(result.current.data).toEqual({ task: 'b' }))

    await act(async () => pending.get('/tasks/a')!.reject(new Error('a failed')))
    await new Promise((r) => setTimeout(r, 20))

    expect(result.current.error).toBeUndefined()
    expect(result.current.data).toEqual({ task: 'b' })
  })

  it('reads the current path when an older reload is called', async () => {
    const fetchMock = vi.fn(async (url: string) => json({ task: url }))
    vi.stubGlobal('fetch', fetchMock)
    const { result, rerender } = mount()
    const first = result.current.reload
    rerender({ path: '/tasks/b' })
    await waitFor(() => expect(result.current.data).toEqual({ task: '/tasks/b' }))

    act(() => first())

    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith('/tasks/b', expect.anything()))
  })
})
