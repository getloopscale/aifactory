export type Navigation = 'stay' | 'external' | 'refuse'

/** Where a navigation goes: the panel's origin stays, another web origin is the system browser's, anything else is refused. */
export function navigationFor(target: string, panelOrigin: string): Navigation {
  let url: URL
  try {
    url = new URL(target)
  } catch {
    return 'refuse'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'refuse'
  return url.origin === panelOrigin ? 'stay' : 'external'
}

type Prevented = { preventDefault(): void }
type FrameNavigation = Prevented & { url: string; isMainFrame: boolean }

/** What `guardPanel` needs of a window's `webContents`, so the guard is tested without Electron. */
export interface GuardedContents {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  on(event: 'will-navigate', listener: (event: Prevented, url: string) => void): unknown
  on(event: 'will-redirect', listener: (details: FrameNavigation) => void): unknown
  on(event: 'will-frame-navigate', listener: (details: FrameNavigation) => void): unknown
}

/** What `guardPanel` needs of the window's session. */
export interface GuardedSession {
  setPermissionRequestHandler(
    handler: (
      contents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details: { requestingUrl?: string; isMainFrame: boolean },
    ) => void,
  ): void
  setPermissionCheckHandler(
    handler: (
      contents: unknown,
      permission: string,
      requestingOrigin: string,
      details: { isMainFrame: boolean },
    ) => boolean,
  ): void
  setDevicePermissionHandler(handler: (details: { origin: string }) => boolean): void
}

/** The origin of a URL, or null when it is not one. */
function originOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * The only permission the panel is granted is notifications, and only to the panel's own main frame:
 * the session is shared, so a request from another origin or an embedded frame gets nothing.
 */
export function permissionGranted(
  request: { permission: string; requestingUrl?: string; isMainFrame: boolean },
  panelOrigin: string | null,
): boolean {
  return (
    request.permission === 'notifications' &&
    request.isMainFrame &&
    panelOrigin !== null &&
    originOf(request.requestingUrl) === panelOrigin
  )
}

/**
 * Guards the panel window: a navigation, a redirect and a `window.open` are all decided by
 * `navigationFor` (another web origin goes to `openExternal`), a subframe stays on the panel's origin
 * (nothing is opened for it), and every permission but the panel's notifications is denied, whether
 * requested, checked or asked for a device. `panelOrigin` is read on each event, since the owner may
 * change the address.
 */
export function guardPanel(
  contents: GuardedContents,
  session: GuardedSession,
  panelOrigin: () => string | null,
  openExternal: (url: string) => void,
): void {
  const decide = (url: string): Navigation => {
    const current = panelOrigin()
    return current ? navigationFor(url, current) : 'refuse'
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (decide(url) === 'external') openExternal(url)
    return { action: 'deny' }
  })
  const leave = (event: Prevented, url: string) => {
    const where = decide(url)
    if (where === 'stay') return
    event.preventDefault()
    if (where === 'external') openExternal(url)
  }
  // A subframe stays on the panel's origin; an embedded page never opens the system browser.
  const keepSubframe = (details: FrameNavigation) => {
    if (decide(details.url) !== 'stay') details.preventDefault()
  }
  contents.on('will-navigate', leave)
  contents.on('will-redirect', (details) =>
    details.isMainFrame ? leave(details, details.url) : keepSubframe(details),
  )
  contents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame) keepSubframe(details) // will-navigate decides the main frame
  })
  session.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(permissionGranted({ permission, ...details }, panelOrigin())),
  )
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    permissionGranted(
      { permission, requestingUrl: requestingOrigin, isMainFrame: details.isMainFrame },
      panelOrigin(),
    ),
  )
  session.setDevicePermissionHandler(() => false)
}
