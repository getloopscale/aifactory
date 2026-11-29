import { describe, expect, it } from 'vitest'
import {
  guardPanel,
  navigationFor,
  permissionGranted,
  type GuardedContents,
  type GuardedSession,
} from './navigation'

const origin = 'http://localhost:3000'

describe('navigationFor', () => {
  it('keeps the panel origin in the window', () => {
    expect(navigationFor('http://localhost:3000/tasks/4', origin)).toBe('stay')
  })
  it('hands another origin to the system browser', () => {
    expect(navigationFor('https://github.com/x/y', origin)).toBe('external')
    expect(navigationFor('http://localhost:3001/', origin)).toBe('external')
    expect(navigationFor('https://localhost:3000/', origin)).toBe('external')
  })
  it('refuses file, javascript and malformed URLs', () => {
    expect(navigationFor('file:///etc/passwd', origin)).toBe('refuse')
    expect(navigationFor('javascript:alert(1)', origin)).toBe('refuse')
    expect(navigationFor('not a url', origin)).toBe('refuse')
  })
})

type Listener = (event: { preventDefault(): void }, url: string) => void

function fakePanel(origin: string | null = 'http://localhost:3000') {
  const listeners: Record<string, Listener> = {}
  let openHandler: ((details: { url: string }) => { action: 'deny' }) | null = null
  let permissionHandler:
    ((contents: unknown, permission: string, callback: (granted: boolean) => void) => void) | null =
    null
  const contents: GuardedContents = {
    setWindowOpenHandler: (handler) => {
      openHandler = handler
    },
    on: (event: string, listener: Listener) => {
      listeners[event] = listener
      return undefined
    },
  }
  const session: GuardedSession = {
    setPermissionRequestHandler: (handler) => {
      permissionHandler = handler
    },
  }
  const opened: string[] = []
  guardPanel(
    contents,
    session,
    () => origin,
    (url) => opened.push(url),
  )
  const fire = (event: 'will-navigate' | 'will-redirect', url: string) => {
    let prevented = false
    listeners[event]({ preventDefault: () => (prevented = true) }, url)
    return prevented
  }
  const ask = (permission: string) => {
    let granted: boolean | null = null
    permissionHandler?.(null, permission, (g) => (granted = g))
    return granted
  }
  return { fire, opened, ask, open: (url: string) => openHandler?.({ url }) }
}

describe('guardPanel', () => {
  for (const event of ['will-navigate', 'will-redirect'] as const) {
    describe(event, () => {
      it('lets the panel origin through', () => {
        const panel = fakePanel()
        expect(panel.fire(event, 'http://localhost:3000/inbox')).toBe(false)
        expect(panel.opened).toEqual([])
      })
      it('stops another origin and hands it to the system browser', () => {
        const panel = fakePanel()
        expect(panel.fire(event, 'https://evil.example/login')).toBe(true)
        expect(panel.opened).toEqual(['https://evil.example/login'])
      })
      it('stops a refused target and opens nothing', () => {
        const panel = fakePanel()
        expect(panel.fire(event, 'file:///etc/passwd')).toBe(true)
        expect(panel.opened).toEqual([])
      })
      it('refuses everything while no address is set', () => {
        const panel = fakePanel(null)
        expect(panel.fire(event, 'http://localhost:3000/')).toBe(true)
        expect(panel.opened).toEqual([])
      })
    })
  }
  it('denies every window.open and sends a web origin to the system browser', () => {
    const panel = fakePanel()
    expect(panel.open('https://github.com/x')).toEqual({ action: 'deny' })
    expect(panel.open('javascript:alert(1)')).toEqual({ action: 'deny' })
    expect(panel.opened).toEqual(['https://github.com/x'])
  })
  it('grants notifications and denies any other permission', () => {
    const panel = fakePanel()
    expect(panel.ask('notifications')).toBe(true)
    for (const permission of ['media', 'geolocation', 'clipboard-read', 'openExternal', 'hid']) {
      expect(panel.ask(permission), permission).toBe(false)
    }
    expect(permissionGranted('notifications')).toBe(true)
  })
})
