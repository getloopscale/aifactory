import { useCallback, useEffect, useState } from 'react'

import type { ChatModel } from '../../shared/panel'

import { get } from './api'
import type { Connection } from './chat'

/** Whether the owner still has to connect the ChatGPT subscription before this model can answer. */
export function useChatgptConnection(model: ChatModel) {
  const [connection, setConnection] = useState<Connection>()
  const [error, setError] = useState<string>()
  const recheck = useCallback(() => {
    get<Connection>('/api/panel/chat/connection')
      .then((next) => {
        setConnection(next)
        setError(undefined)
      })
      // A failed read says nothing about the subscription: the connection stays unknown and the error is kept.
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => {
    if (model === 'codex') recheck()
  }, [model, recheck])
  return {
    needsConnection: model === 'codex' && connection !== undefined && !connection.connected,
    error,
    recheck,
  }
}
