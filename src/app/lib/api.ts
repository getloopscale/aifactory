/** The panel's own API. State-changing calls carry the header the framework's CSRF check wants. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The `error` code the API answered with, such as `workspace_unavailable`, when it sent one. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.method && init.method !== 'GET' ? { 'x-loopzero-action': '1' } : {}),
      ...init.headers,
    },
  })
  const text = await response.text()
  if (!response.ok) {
    const data = parseError(text)
    const error = data as { message?: string; error?: { message?: string } | string } | undefined
    const message =
      error?.message ??
      (typeof error?.error === 'object' ? error.error?.message : undefined) ??
      `${response.status}`
    throw new ApiError(
      message,
      response.status,
      typeof error?.error === 'string' ? error.error : undefined,
    )
  }
  return (text ? JSON.parse(text) : undefined) as T
}

/** The body of an error, or undefined when it is empty or not JSON (a proxy's HTML page, plain text). */
function parseError(text: string): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

export const get = <T>(path: string) => request<T>(path)
export const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
export const put = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body) })
export const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body) })
export const del = <T>(path: string) => request<T>(path, { method: 'DELETE' })
