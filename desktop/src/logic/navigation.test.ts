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
type FrameListener = (details: {
  url: string
  isMainFrame: boolean
  preventDefault(): void
}) => void
type RequestHandler = Parameters<GuardedSession['setPermissionRequestHandler']>[0]
type CheckHandler = Parameters<GuardedSession['setPermissionCheckHandler']>[0]
type DeviceHandler = Parameters<GuardedSession['setDevicePermissionHandler']>[0]

const PANEL = 'http://localhost:3000'

function fakePanel(origin: string | null = PANEL) {
  const listeners: Record<string, Listener> = {}
  let frameListener: FrameListener | null = null
  let redirectListener: FrameListener | null = null
  let openHandler: ((details: { url: string }) => { action: 'deny' }) | null = null
  let request: RequestHandler | null = null
  let check: CheckHandler | null = null
  let device: DeviceHandler | null = null
  const contents: GuardedContents = {
    setWindowOpenHandler: (handler) => {
      openHandler = handler
    },
    on: (event: string, listener: Listener | FrameListener) => {
      if (event === 'will-frame-navigate') frameListener = listener as FrameListener
      else if (event === 'will-redirect') redirectListener = listener as FrameListener
      else listeners[event] = listener as Listener
      return undefined
    },
  }
  const session: GuardedSession = {
    setPermissionRequestHandler: (handler) => {
      request = handler
    },
    setPermissionCheckHandler: (handler) => {
      check = handler
    },
    setDevicePermissionHandler: (handler) => {
      device = handler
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
    const preventDefault = () => (prevented = true)
    if (event === 'will-navigate') listeners[event]({ preventDefault }, url)
    else redirectListener?.({ url, isMainFrame: true, preventDefault })
    return prevented
  }
  const subframeRedirect = (url: string) => {
    let prevented = false
    redirectListener?.({ url, isMainFrame: false, preventDefault: () => (prevented = true) })
    return prevented
  }
  const frame = (url: string, isMainFrame = false) => {
    let prevented = false
    frameListener?.({ url, isMainFrame, preventDefault: () => (prevented = true) })
    return prevented
  }
  const ask = (permission: string, requestingUrl = `${PANEL}/inbox`, isMainFrame = true) => {
    let granted = null as boolean | null
    request?.(null, permission, (g) => (granted = g), { requestingUrl, isMainFrame })
    return granted
  }
  const checks = (permission: string, requestingOrigin = PANEL, isMainFrame = true) =>
    check?.(null, permission, requestingOrigin, { isMainFrame })
  const devices = () => device?.({ origin: PANEL })
  return {
    fire,
    frame,
    subframeRedirect,
    opened,
    ask,
    checks,
    devices,
    open: (url: string) => openHandler?.({ url }),
  }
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
  describe('will-frame-navigate', () => {
    it('lets a subframe load the panel origin', () => {
      const panel = fakePanel()
      expect(panel.frame('http://localhost:3000/embed')).toBe(false)
    })
    it('stops a subframe going to another origin or a refused target, and opens nothing', () => {
      const panel = fakePanel()
      expect(panel.frame('https://evil.example/')).toBe(true)
      expect(panel.frame('file:///etc/passwd')).toBe(true)
      expect(panel.opened).toEqual([])
    })
    it('stops every subframe navigation while no address is set', () => {
      expect(fakePanel(null).frame('http://localhost:3000/')).toBe(true)
    })
    it('stops a subframe redirect to another origin without opening it', () => {
      const panel = fakePanel()
      expect(panel.subframeRedirect('http://localhost:3000/embed')).toBe(false)
      expect(panel.subframeRedirect('https://evil.example/')).toBe(true)
      expect(panel.opened).toEqual([])
    })
    it('leaves the main frame to will-navigate, so a link opens once', () => {
      const panel = fakePanel()
      expect(panel.frame('https://evil.example/', true)).toBe(false)
      expect(panel.opened).toEqual([])
    })
  })
  it('denies every window.open and sends a web origin to the system browser', () => {
    const panel = fakePanel()
    expect(panel.open('https://github.com/x')).toEqual({ action: 'deny' })
    expect(panel.open('javascript:alert(1)')).toEqual({ action: 'deny' })
    expect(panel.opened).toEqual(['https://github.com/x'])
  })
  describe('permission requests', () => {
    it('grants notifications to the panel main frame and denies any other permission', () => {
      const panel = fakePanel()
      expect(panel.ask('notifications')).toBe(true)
      for (const permission of ['media', 'geolocation', 'clipboard-read', 'openExternal', 'hid']) {
        expect(panel.ask(permission), permission).toBe(false)
      }
    })
    it('denies notifications to another origin, a subframe, or with no address set', () => {
      expect(fakePanel().ask('notifications', 'https://evil.example/')).toBe(false)
      expect(fakePanel().ask('notifications', 'https://localhost:3000/')).toBe(false)
      expect(fakePanel().ask('notifications', `${PANEL}/`, false)).toBe(false)
      expect(fakePanel().ask('notifications', 'not a url')).toBe(false)
      expect(fakePanel(null).ask('notifications')).toBe(false)
    })
  })
  describe('permission checks', () => {
    it('answers the same as a request', () => {
      const panel = fakePanel()
      expect(panel.checks('notifications')).toBe(true)
      expect(panel.checks('notifications', `${PANEL}/`)).toBe(true)
      for (const permission of ['media', 'hid', 'usb', 'serial', 'clipboard-read']) {
        expect(panel.checks(permission), permission).toBe(false)
      }
      expect(panel.checks('notifications', 'https://evil.example')).toBe(false)
      expect(panel.checks('notifications', PANEL, false)).toBe(false)
      expect(fakePanel(null).checks('notifications')).toBe(false)
    })
  })
  it('grants no device', () => {
    expect(fakePanel().devices()).toBe(false)
  })
})

describe('permissionGranted', () => {
  it('needs notifications, the panel origin and the main frame', () => {
    const ok = { permission: 'notifications', requestingUrl: PANEL, isMainFrame: true }
    expect(permissionGranted(ok, PANEL)).toBe(true)
    expect(permissionGranted({ ...ok, permission: 'media' }, PANEL)).toBe(false)
    expect(permissionGranted({ ...ok, isMainFrame: false }, PANEL)).toBe(false)
    expect(permissionGranted({ ...ok, requestingUrl: undefined }, PANEL)).toBe(false)
    expect(permissionGranted(ok, null)).toBe(false)
  })
})
