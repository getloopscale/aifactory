import { useEffect, useState, type FormEvent } from 'react'

import { Button, Input } from '@getloopscale/ui'

import { get, post } from '../lib/api'
import { useCopy } from '../lib/copy'

/** What the server said about sign-in: not asked yet, configured or not, or a read that failed. */
type Status = 'loading' | 'configured' | 'unconfigured' | 'failed'

export default function LoginPage() {
  const { t } = useCopy()
  const [token, setToken] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>('loading')

  useEffect(() => {
    let live = true
    get<{ configured: boolean }>('/api/panel/login').then(
      (answer) => live && setStatus(answer.configured ? 'configured' : 'unconfigured'),
      () => live && setStatus('failed'),
    )
    return () => {
      live = false
    }
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await post('/api/panel/login', { token })
      window.location.assign('/')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  if (status === 'unconfigured') {
    return (
      <div className="mx-auto mt-16 max-w-sm space-y-3">
        <h1 className="text-xl font-semibold">{t.login.title}</h1>
        <p role="status" className="text-sm text-foreground">
          {t.login.notConfigured}
        </p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="mx-auto mt-16 max-w-sm space-y-3">
      <h1 className="text-xl font-semibold">{t.login.title}</h1>
      {status === 'failed' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t.login.statusFailed}
        </p>
      ) : null}
      <label className="block text-sm">
        <span className="text-foreground">{t.login.token}</span>
        <Input
          type="password"
          autoComplete="current-password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="mt-1 w-full"
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={busy || token === ''}>
        {t.login.submit}
      </Button>
    </form>
  )
}
