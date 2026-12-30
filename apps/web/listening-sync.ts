import { useEffect, useRef, useState } from 'react'
import { changeListening, emptyListening, type Listening, type ListeningAction, type Queue } from '../shared/listening.mjs'
import { readLocal, writeLocal } from './types'

type LinkResult = { token: string; state: Listening }
type PairCode = { code: string; expiresAt: number }
const accountSession = 'account-session'

async function request<T>(token: string, path = '', method = 'GET', body?: unknown, background = false): Promise<T> {
  const data = body === undefined ? undefined : JSON.stringify(body)
  const headers: Record<string, string> = {}
  if (token && token !== accountSession) headers.Authorization = 'Bearer ' + token
  if (data) headers['Content-Type'] = 'application/json'
  const response = await fetch('/api/listening' + path, { method, headers, body: data, keepalive: background && (!data || data.length < 60_000) })
  if (response.status === 204) return undefined as T
  const result = await response.json()
  if (!response.ok) throw Object.assign(Error(result.message ?? 'Listening sync is unavailable.'), { status: response.status })
  return result
}

export function newPlaylistId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function useListeningSync(usesAccount = false) {
  const [token, setToken] = useState(() => usesAccount ? accountSession : readLocal('listenerToken', ''))
  const auth = useRef(token)
  const [local, setLocal] = useState<Listening>(() => ({
    ...emptyListening, favorites: readLocal('favorites', []), playlists: readLocal('playlists', []),
  }))
  const localRef = useRef(local)
  const [shared, setShared] = useState<Listening | null>(null)
  const sharedRef = useRef(shared)
  const [status, setStatus] = useState<'checking' | 'connected' | 'offline' | 'expired'>(token ? 'checking' : 'offline')
  const mutation = useRef(0)
  const pending = useRef(0)
  const writes = useRef<Promise<unknown>>(Promise.resolve())
  const checkpointStamp = useRef(0)
  const claimId = useRef(0)
  const claimPending = useRef(false)
  const lastCheckpoint = useRef('')

  function updateShared(next: Listening | null) {
    sharedRef.current = next
    setShared(next)
  }

  function updateLocal(next: Listening) {
    localRef.current = next
    setLocal(next)
    writeLocal('favorites', next.favorites)
    writeLocal('playlists', next.playlists)
  }

  function connect(result: LinkResult) {
    auth.current = result.token
    writeLocal('listenerToken', result.token)
    lastCheckpoint.current = ''
    claimPending.current = false
    setToken(result.token)
    updateShared(result.state)
    setStatus('connected')
  }

  useEffect(() => {
    if (!token) return
    let disposed = false
    let busy = false
    async function refresh() {
      if (disposed || busy || pending.current) return
      const version = mutation.current
      busy = true
      try {
        const next = await request<Listening>(token)
        if (!disposed && auth.current === token && version === mutation.current) {
          updateShared(next)
          setStatus('connected')
        }
      } catch (error) {
        if (!disposed && auth.current === token) setStatus((error as { status?: number }).status === 401 ? 'expired' : 'offline')
      } finally {
        busy = false
      }
    }
    const tick = window.setInterval(refresh, 2200)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    void refresh()
    return () => {
      disposed = true
      window.clearInterval(tick)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [token])

  async function change(action: ListeningAction) {
    const activeToken = auth.current
    if (!activeToken) {
      updateLocal(changeListening(localRef.current, action))
      return
    }
    mutation.current++
    pending.current++
    const work = writes.current.then(async () => {
      if (auth.current !== activeToken) return
      const next = await request<Listening>(activeToken, '', 'PATCH', action)
      if (auth.current === activeToken) {
        updateShared(next)
        setStatus('connected')
      }
    })
    writes.current = work.catch(() => {})
    try { await work } finally { pending.current-- }
  }

  async function sendCheckpoint(queue: Queue, claim: boolean, background = false) {
    const activeToken = auth.current
    if (!activeToken || !queue.ids[queue.index]) return
    if (claim) {
      claimId.current++
      claimPending.current = true
    }
    const currentClaim = claimId.current
    const ownsRequest = claimPending.current
    const signature = JSON.stringify([queue.ids, queue.index, Math.floor(queue.position * 10)])
    if (!ownsRequest && signature === lastCheckpoint.current) return
    const stamp = Math.max(Date.now(), checkpointStamp.current + 1)
    checkpointStamp.current = stamp
    lastCheckpoint.current = signature
    await request<void>(activeToken, '/checkpoint', 'PUT', { queue, stamp, claim: ownsRequest }, background).then(() => {
      if (auth.current === activeToken && claimId.current === currentClaim) claimPending.current = false
    }, () => {
      if (auth.current === activeToken && lastCheckpoint.current === signature) lastCheckpoint.current = ''
    })
  }

  return {
    state: token ? shared ?? emptyListening : local,
    linked: Boolean(token), usesAccount, status, change, sendCheckpoint,
    async create(checkpoint: Queue | null) {
      connect(await request<LinkResult>('', '/profile', 'POST', { ...localRef.current, checkpoint }))
    },
    async link(code: string) { connect(await request<LinkResult>('', '/link', 'POST', { code })) },
    code: () => request<PairCode>(auth.current, '/code', 'POST'),
    async disconnect() {
      await request<void>(auth.current, '/device', 'DELETE')
      const latest = sharedRef.current
      if (latest) {
        updateLocal(latest)
        if (latest.checkpoint) writeLocal('queue', latest.checkpoint)
      }
      auth.current = ''
      writeLocal('listenerToken', '')
      setToken('')
      updateShared(null)
    },
  }
}

export type ListeningSync = ReturnType<typeof useListeningSync>
