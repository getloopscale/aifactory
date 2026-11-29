// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TranscriptEvent } from '../../shared/panel'

const listeners = new Set<(e: unknown) => void>()
const opens = new Set<() => void>()
vi.mock('../lib/live', () => ({
  subscribe: (l: (e: unknown) => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  onStreamOpen: (l: () => void) => {
    opens.add(l)
    return () => opens.delete(l)
  },
}))
vi.mock('@getloopscale/loopzero-ui', () => ({ ToolCallCard: () => null }))

import { useTranscript } from './Transcript'

const step = (seq: number): TranscriptEvent => ({
  seq,
  role: 'builder',
  attempt: 1,
  kind: 'message',
  tool: null,
  content: `s${seq}`,
  at: '2026-11-29T00:00:00.000Z',
})
const seqs = (events: TranscriptEvent[]) => events.map((e) => e.seq)
const open = () =>
  act(() => {
    for (const l of [...opens]) l()
  })
const push = (taskId: number, seq: number) =>
  act(() => {
    for (const l of [...listeners]) l({ type: 'agent', taskId, event: step(seq) })
  })

/** The server's transcript: what is stored, `pageSize` steps a page. Each answer can be held back. */
function serve(stored: Map<number, TranscriptEvent[]>, pageSize = 100) {
  const urls: string[] = []
  let gate: Promise<void> | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url)
      if (gate) await gate
      const taskId = Number(/tasks\/(\d+)\//.exec(url)![1])
      if (taskId === 0) return new Response('{"error":"boom"}', { status: 500 })
      const after = Number(new URL(url, 'http://x').searchParams.get('after'))
      const rest = (stored.get(taskId) ?? []).filter((e) => e.seq > after)
      return new Response(
        JSON.stringify({ events: rest.slice(0, pageSize), more: rest.length > pageSize }),
      )
    }),
  )
  return {
    urls,
    hold() {
      let release = () => {}
      gate = new Promise<void>((r) => (release = r))
      return () => {
        gate = undefined
        release()
      }
    },
  }
}

afterEach(() => {
  cleanup()
  listeners.clear()
  opens.clear()
  vi.unstubAllGlobals()
})

describe('useTranscript', () => {
  it('reads the steps written while the stream was down once it opens again', async () => {
    const stored = new Map([[5, [step(1), step(2)]]])
    const { urls } = serve(stored)
    const { result } = renderHook(() => useTranscript(5))
    await waitFor(() => expect(seqs(result.current.events)).toEqual([1, 2]))

    stored.set(5, [step(1), step(2), step(3), step(4)])
    open()

    await waitFor(() => expect(seqs(result.current.events)).toEqual([1, 2, 3, 4]))
    expect(urls.at(-1)).toBe('/api/panel/tasks/5/transcript?after=2')
  })

  it('reads every page of what was missed', async () => {
    const stored = new Map([[5, [step(1)]]])
    const { urls } = serve(stored, 2)
    const { result } = renderHook(() => useTranscript(5))
    await waitFor(() => expect(seqs(result.current.events)).toEqual([1]))

    stored.set(5, [1, 2, 3, 4, 5, 6].map(step))
    open()

    await waitFor(() => expect(seqs(result.current.events)).toEqual([1, 2, 3, 4, 5, 6]))
    expect(urls.slice(-3)).toEqual([
      '/api/panel/tasks/5/transcript?after=1',
      '/api/panel/tasks/5/transcript?after=3',
      '/api/panel/tasks/5/transcript?after=5',
    ])
  })

  it('keeps a live step that came during a read, and reads from the pages, not from it', async () => {
    const stored = new Map([[5, [step(1)]]])
    const server = serve(stored)
    const { result } = renderHook(() => useTranscript(5))
    await waitFor(() => expect(seqs(result.current.events)).toEqual([1]))

    stored.set(5, [1, 2, 3, 4].map(step))
    const release = server.hold()
    open()
    push(5, 5)
    // Opened again while the first read is in flight: one more read follows it.
    open()
    release()

    await waitFor(() => expect(server.urls).toHaveLength(3))
    await waitFor(() => expect(seqs(result.current.events)).toEqual([1, 2, 3, 4, 5]))
    expect(server.urls.slice(1)).toEqual([
      '/api/panel/tasks/5/transcript?after=1',
      '/api/panel/tasks/5/transcript?after=4',
    ])
  })

  it('forgets the error and the steps of the task it showed before', async () => {
    serve(new Map([[7, [step(1)]]]))
    const { result, rerender } = renderHook(({ id }) => useTranscript(id), {
      initialProps: { id: 0 },
    })
    await waitFor(() => expect(result.current.error).toBeDefined())

    rerender({ id: 7 })

    await waitFor(() => expect(seqs(result.current.events)).toEqual([1]))
    expect(result.current.error).toBeUndefined()
  })

  it('drops a late answer about the task it showed before', async () => {
    const server = serve(
      new Map([
        [5, [step(1), step(2)]],
        [7, [step(9)]],
      ]),
    )
    const release = server.hold()
    const { result, rerender } = renderHook(({ id }) => useTranscript(id), {
      initialProps: { id: 5 },
    })
    rerender({ id: 7 })
    release()

    await waitFor(() => expect(seqs(result.current.events)).toEqual([9]))
    await new Promise((r) => setTimeout(r, 20))
    expect(seqs(result.current.events)).toEqual([9])
  })
})
