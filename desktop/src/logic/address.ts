export type AddressCheck = { ok: true; origin: string } | { ok: false; reason: string }

/** The origin of what the owner typed: a bare host gets `https://`, a path or query is dropped. */
export function parseAddress(input: string): AddressCheck {
  const text = input.trim()
  if (text === '') return { ok: false, reason: 'Type the address of the panel.' }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return { ok: false, reason: `"${text}" is not an address.` }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `Only http and https addresses are allowed, not ${url.protocol}` }
  }
  if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
    return {
      ok: false,
      reason: `${url.host} is not on this machine or a private network: use https:// for it.`,
    }
  }
  return { ok: true, origin: url.origin }
}

/** The four bytes of a dotted IPv4 address, or null. `URL` has already normalised forms like `127.1`. */
function ipv4(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null
  const bytes = parts.map(Number)
  return bytes.every((b) => b <= 255) ? bytes : null
}

function privateIpv4([a, b]: number[]): boolean {
  return (
    a === 127 || // loopback
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) || // link-local
    (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT, used by tailnets
  )
}

function privateIpv6(host: string): boolean {
  const ip = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (ip === '::1') return true
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip)
  if (mapped) {
    const high = parseInt(mapped[1], 16)
    return privateIpv4([high >> 8, high & 0xff])
  }
  return /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip) // unique local, link-local
}

/**
 * Whether a host is reached without crossing the internet, so plain http is acceptable for it:
 * `localhost` and its subdomains, and a literal loopback, private or link-local IP address. A name is
 * never resolved: one that only looks private is still a public name.
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host.startsWith('[')) return privateIpv6(host)
  const bytes = ipv4(host)
  return bytes !== null && privateIpv4(bytes)
}

/** An origin the address check still accepts, exactly as it gives it, or null. */
function acceptedOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = parseAddress(value)
  return parsed.ok && parsed.origin === value ? parsed.origin : null
}

/**
 * The origin kept in `settings.json`, held to the same rules as one the owner types now: an origin
 * saved before a rule (a public `http://` one) is dropped, so the app asks for the address again.
 */
export function savedOrigin(saved: unknown): string | null {
  if (typeof saved !== 'object' || saved === null) return null
  return acceptedOrigin((saved as { origin?: unknown }).origin)
}

/** Where the tray reads the inbox with the panel's cookie, or null for an origin the check refuses. */
export function inboxUrl(origin: string | null): string | null {
  const accepted = acceptedOrigin(origin)
  return accepted ? `${accepted}/api/panel/inbox` : null
}

/** Whether a body answered by `/api/health` has the factory's shape. */
export function isFactoryHealth(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  const b = body as Record<string, unknown>
  return b.status === 'ok' && b.framework === 'LoopZero'
}

/** Checks an origin by reading its `/api/health`. `fetcher` is `fetch` in the app and a fake in tests. */
export async function checkAddress(
  input: string,
  fetcher: (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>,
): Promise<AddressCheck> {
  const parsed = parseAddress(input)
  if (!parsed.ok) return parsed
  let response
  try {
    response = await fetcher(`${parsed.origin}/api/health`)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `${parsed.origin} did not answer: ${why}` }
  }
  if (!response.ok) {
    return { ok: false, reason: `${parsed.origin}/api/health answered ${response.status}.` }
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { ok: false, reason: `${parsed.origin}/api/health did not answer JSON.` }
  }
  if (!isFactoryHealth(body)) {
    return {
      ok: false,
      reason: `${parsed.origin} is not the factory's panel: /api/health answered another shape.`,
    }
  }
  return { ok: true, origin: parsed.origin }
}
