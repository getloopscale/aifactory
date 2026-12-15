import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

const root = join(__dirname, '..', '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')

describe('the installable panel', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest')) as {
    name: string
    short_name: string
    display: string
    start_url: string
    icons: { src: string; sizes: string; purpose?: string }[]
  }

  it('has a standalone manifest with both icon sizes and a maskable one', () => {
    expect(manifest.name).toBe('LoopFactory')
    expect(manifest.short_name).toBe('LoopFactory')
    expect(manifest.display).toBe('standalone')
    expect(manifest.start_url).toBe('/')
    const sizes = manifest.icons.map((i) => i.sizes)
    expect(sizes).toContain('192x192')
    expect(sizes).toContain('512x512')
    expect(manifest.icons.some((i) => i.purpose === 'maskable')).toBe(true)
    for (const icon of manifest.icons) read(`public${icon.src}`)
  })

  it('links the manifest and names the page LoopFactory', () => {
    const html = read('index.html')
    expect(html).toContain('<title>LoopFactory</title>')
    expect(html).toContain('name="apple-mobile-web-app-title" content="LoopFactory"')
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"')
    expect(html).toContain('name="theme-color"')
    expect(html).toContain('rel="apple-touch-icon"')
    expect(html).toContain('name="apple-mobile-web-app-capable"')
  })

  it('keeps no scaffold page in public/, so the root index.html is the only shell', () => {
    expect(existsSync(join(root, 'public', 'index.html'))).toBe(false)
  })

  it('has a worker that handles install and activate and registers no fetch handler', () => {
    const worker = read('public/sw.js')
    expect(worker).toContain("addEventListener('install'")
    expect(worker).toContain("addEventListener('activate'")
    expect(worker).not.toMatch(/addEventListener\(\s*['"]fetch['"]/)
    expect(worker).not.toMatch(/onfetch/)
    expect(worker).not.toMatch(/caches\./)
  })

  it('shows a notification per task on push and focuses or opens the link on click', () => {
    const worker = read('public/sw.js')
    expect(worker).toContain("addEventListener('push'")
    expect(worker).toContain('showNotification')
    expect(worker).toMatch(/tag:\s*data\.tag/)
    expect(worker).toContain("addEventListener('notificationclick'")
    expect(worker).toContain('matchAll')
    expect(worker).toContain('openWindow')
  })
})

/** A window the worker can find: where it is, and whether it was focused or sent elsewhere. */
const windowAt = (url: string) => ({ url, focus: vi.fn(async () => 'focused'), navigate: vi.fn() })

/** Runs the worker with fake clients and clicks a notification that links to `url`. */
async function click(url: string, windows: ReturnType<typeof windowAt>[]) {
  const listeners = new Map<string, (event: unknown) => void>()
  const openWindow = vi.fn(async () => 'opened')
  const self = {
    location: { origin: 'https://panel.test' },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    clients: { matchAll: async () => windows, openWindow },
  }
  runInNewContext(read('public/sw.js'), { self, URL })
  let done: Promise<unknown> = Promise.resolve()
  listeners.get('notificationclick')!({
    notification: { close: vi.fn(), data: { url } },
    waitUntil: (promise: Promise<unknown>) => (done = promise),
  })
  return { result: await done, openWindow }
}

describe('a push without a title', () => {
  it('is shown as LoopFactory, still grouped by its tag', async () => {
    const listeners = new Map<string, (event: unknown) => void>()
    const showNotification = vi.fn(async () => undefined)
    const self = {
      location: { origin: 'https://panel.test' },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
      registration: { showNotification },
    }
    runInNewContext(read('public/sw.js'), { self, URL })
    let done: Promise<unknown> = Promise.resolve()
    listeners.get('push')!({
      data: { json: () => ({ body: 'b', url: '/' }) },
      waitUntil: (promise: Promise<unknown>) => (done = promise),
    })
    await done
    expect(showNotification).toHaveBeenCalledWith(
      'LoopFactory',
      expect.objectContaining({ tag: 'aifactory' }),
    )
  })
})

describe('the chat pages', () => {
  it('name the tab LoopFactory', () => {
    for (const page of ['src/app/page.tsx', 'src/app/chat/[chatId]/page.tsx']) {
      expect(read(page)).toContain('<Metadata title="LoopFactory"')
    }
  })
})

describe('a click on a notification', () => {
  it('focuses a window already at the link', async () => {
    const other = windowAt('https://panel.test/chat/1')
    const there = windowAt('https://panel.test/tasks/4')
    const { result, openWindow } = await click('/tasks/4', [other, there])
    expect(result).toBe('focused')
    expect(there.focus).toHaveBeenCalled()
    expect(other.focus).not.toHaveBeenCalled()
    expect(other.navigate).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
  })

  it('opens a new window and leaves the others where they are, drafts included', async () => {
    const other = windowAt('https://panel.test/chat/1')
    const { result, openWindow } = await click('/tasks/4', [other])
    expect(result).toBe('opened')
    expect(openWindow).toHaveBeenCalledWith('/tasks/4')
    expect(other.navigate).not.toHaveBeenCalled()
    expect(other.focus).not.toHaveBeenCalled()
  })
})
