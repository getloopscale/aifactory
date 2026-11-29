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

/** What `guardPanel` needs of a window's `webContents`, so the guard is tested without Electron. */
export interface GuardedContents {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown
  on(
    event: 'will-redirect',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown
}

/** What `guardPanel` needs of the window's session. */
export interface GuardedSession {
  setPermissionRequestHandler(
    handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void,
  ): void
}

/** The only permission the panel is granted: the tray's notices are its own, but the page may ask too. */
export const permissionGranted = (permission: string): boolean => permission === 'notifications'

/**
 * Guards the panel window: a navigation, a redirect and a `window.open` are all decided by
 * `navigationFor` (another web origin goes to `openExternal`), and every permission but notifications
 * is denied. `panelOrigin` is read on each event, since the owner may change the address.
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
  const leave = (event: { preventDefault(): void }, url: string) => {
    const where = decide(url)
    if (where === 'stay') return
    event.preventDefault()
    if (where === 'external') openExternal(url)
  }
  contents.on('will-navigate', leave)
  contents.on('will-redirect', leave)
  session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permissionGranted(permission)),
  )
}
