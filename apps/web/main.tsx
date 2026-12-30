import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Moon, Settings2 } from 'lucide-react'
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import '@fontsource-variable/dm-sans'
import '@fontsource/instrument-serif/latin-400.css'
import { AdminPage } from './admin'
import { AlbumPage, CollectionPage } from './collection'
import { BrandLink, MiniPlayer, QueuePanel } from './components'
import { usePlayer } from './player'
import { RadioPage } from './radio'
import { ListeningSettings } from './listening-settings'
import { useListeningSync } from './listening-sync'
import { PlaylistPicker } from './playlists'
import { authRequest, SignIn, type Access, type Account } from './sign-in'
import type { Station, Track } from './types'
import './style.css'

function App({ account, onExpired, onSignOut }: { account?: Account | null; onExpired: () => void; onSignOut: () => Promise<void> }) {
  const [tracks, setTracks] = useState<Track[]>([])
  const [station, setStation] = useState<Station | null>(null)
  const [loadError, setLoadError] = useState(false)
  const listening = useListeningSync(Boolean(account))
  const favorites = listening.state.favorites
  const [queueOpen, setQueueOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [playlistItems, setPlaylistItems] = useState<string[] | null>(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef<number>(0)
  const player = usePlayer(tracks, station, listening.sendCheckpoint, Boolean(account))
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const canRestore = useRef(true)
  const lastRestored = useRef('')
  const current = player.mode === 'radio' ? player.radioTrack : player.activeTrack
  const adminEnabled = account ? account.role === 'admin' : station?.adminEnabled

  useEffect(() => {
    const abort = new AbortController()
    let timer: number
    let catalogLoaded = false
    let catalogRevision: string | undefined
    async function refresh() {
      try {
        const response = await fetch('/api/station/now', { signal: abort.signal })
        if (account && response.status === 401) { onExpired(); return }
        if (!response.ok) throw Error('Station unavailable')
        const next: Station = await response.json()
        if (!catalogLoaded || next.catalogRevision !== catalogRevision) {
          const catalog = await fetch('/api/tracks', { signal: abort.signal })
          if (account && catalog.status === 401) { onExpired(); return }
          if (!catalog.ok) throw Error('Collection unavailable')
          setTracks(await catalog.json())
          catalogLoaded = true
          catalogRevision = next.catalogRevision
          setLoadError(false)
        }
        setStation(next)
      } catch {
        if (!abort.signal.aborted) {
          setLoadError(!catalogLoaded)
          setStation({ status: 'offline', serverTime: Date.now(), plays: [] })
        }
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(refresh, 1600)
      }
    }
    void refresh()
    return () => {
      abort.abort()
      window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => () => {
    if (!('mediaSession' in navigator)) return
    navigator.mediaSession.metadata = null
    navigator.mediaSession.playbackState = 'none'
    for (const action of ['play', 'pause', 'stop', 'nexttrack', 'previoustrack', 'seekto'] as const) {
      try { navigator.mediaSession.setActionHandler(action, null) } catch { /* Platform-specific action. */ }
    }
  }, [])

  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const media = navigator.mediaSession
    const mode = player.mode
    media.metadata = current && mode !== 'idle' ? new MediaMetadata({
      title: current.title, artist: current.artist, album: current.album,
      artwork: [{ src: new URL(current.art, location.origin).href, sizes: '960x960', type: 'image/jpeg' }],
    }) : null
    media.playbackState = mode === 'idle' ? 'none' : player.status === 'playing' ? 'playing' : 'paused'
    const actions: Array<[MediaSessionAction, MediaSessionActionHandler | null]> = [
      ['play', mode === 'radio' ? () => player.tuneIn() : mode === 'collection' ? player.togglePersonal : null],
      ['pause', mode === 'radio' ? player.stop : mode === 'collection' ? player.togglePersonal : null],
      ['stop', mode === 'idle' ? null : player.stop],
      ['nexttrack', mode === 'collection' ? () => player.next() : null],
      ['previoustrack', mode === 'collection' ? player.previous : null],
      ['seekto', mode === 'collection' ? details => player.seek(details.seekTime ?? 0) : null],
    ]
    for (const [action, handler] of actions) {
      try { media.setActionHandler(action, handler) } catch { /* Platform-specific action. */ }
    }
  }, [current, player.mode, player.status, player.queue, player.repeat])

  function toggle(id: string) {
    void listening.change({ type: 'favorite', trackId: id, enabled: !favorites.includes(id) })
      .catch(error => notify((error as Error).message))
  }

  function notify(message: string) {
    window.clearTimeout(toastTimer.current)
    setToast(message)
    toastTimer.current = window.setTimeout(() => setToast(''), 2800)
  }

  const resumeQueue = listening.state.checkpoint ?? player.queue
  const rememberedTrack = tracks.find(track => track.id === resumeQueue.ids[resumeQueue.index])
  function availableQueue() {
    const available = new Set(tracks.map(track => track.id))
    const index = resumeQueue.ids.slice(0, resumeQueue.index).filter(id => available.has(id)).length
    return { ...resumeQueue, ids: resumeQueue.ids.filter(id => available.has(id)), index }
  }
  useEffect(() => {
    if (player.mode !== 'idle' && !player.restored) canRestore.current = false
    if (!canRestore.current || !rememberedTrack || (pathname !== '/collection' && !pathname.startsWith('/albums/')) ||
        (listening.linked && listening.status === 'checking')) return
    const queue = availableQueue()
    const signature = JSON.stringify(queue)
    if (lastRestored.current !== signature) {
      lastRestored.current = signature
      player.restoreQueue(queue)
    }
  }, [pathname, player.mode, player.restored, resumeQueue, rememberedTrack, listening.linked, listening.status])

  function resume() {
    if (!rememberedTrack) return
    const queue = availableQueue()
    player.playQueue(queue.ids, queue.index, queue.position)
  }
  const props = { tracks, player, favorites, toggle, notify, openQueue: () => setQueueOpen(true), listening,
    savePlaylist: (ids: string[]) => setPlaylistItems(ids), rememberedTrack, resumePosition: resumeQueue.position, resume }
  return <div className={'app ' + (player.mode !== 'idle' ? 'has-player' : '')}>
    <a className="skip" href="#main">Skip to content</a>
    <header className="site-header wrap">
      <BrandLink />
      <nav aria-label="Main navigation">
        <NavLink to="/" end>Radio</NavLink>
        <NavLink to="/collection" className={({ isActive }) => isActive || pathname.startsWith('/albums/') ? 'active' : ''}>Collection</NavLink>
        {adminEnabled && <NavLink to="/admin">Admin</NavLink>}
        <button className={'icon-button listening-settings-button' + (player.sleepTimer ? ' timer-on' : '')} aria-label="Listening settings"
          title={player.sleepTimer ? 'Sleep timer active' : 'Sleep timer and device sync'} onClick={() => setSettingsOpen(true)}>
          {player.sleepTimer ? <Moon aria-hidden="true" /> : <Settings2 aria-hidden="true" />}
        </button>
      </nav>
    </header>
    <audio ref={player.audio} preload="none" data-program-time={player.programTime ?? undefined} {...player.audioEvents} />
    {loadError && <p className="notice wrap" role="alert">Couldn’t load the collection. Reconnecting…</p>}
    <Routes>
      <Route path="/" element={<RadioPage {...props} station={station} />} />
      <Route path="/admin" element={<AdminPage enabled={adminEnabled} privatePilot={Boolean(account)} />} />
      <Route path="/collection" element={<CollectionPage {...props} />} />
      <Route path="/albums/:id" element={<AlbumPage {...props} />} />
      <Route path="*" element={<main id="main" className="wrap empty"><h1>Page unavailable</h1><Link to="/">Back to radio</Link></main>} />
    </Routes>
    <MiniPlayer player={player} join={() => { player.tuneIn(); navigate('/') }} showQueue={props.openQueue} notify={notify} />
    {queueOpen && <QueuePanel player={player} tracks={tracks} close={() => setQueueOpen(false)} savePlaylist={() => {
      setQueueOpen(false)
      setPlaylistItems(player.queue.ids)
    }} />}
    {settingsOpen && <ListeningSettings player={player} listening={listening} close={() => setSettingsOpen(false)} account={account}
      signOut={async () => {
        if (player.mode === 'collection' && !player.restored) await listening.sendCheckpoint(player.getQueue(), false)
        player.stop()
        await onSignOut()
      }} />}
    {playlistItems && <PlaylistPicker ids={playlistItems} listening={listening} close={() => setPlaylistItems(null)} notify={notify} />}
    <div className="toast" role="status">{toast}</div>
  </div>
}

function AccessGate() {
  const [access, setAccess] = useState<Access | null>(null)
  const [failed, setFailed] = useState(false)
  const [expired, setExpired] = useState(false)
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('invite'))

  async function check() {
    setFailed(false)
    try { setAccess(await authRequest('session')) } catch { setFailed(true) }
  }

  useEffect(() => {
    function captureInvite() {
      const params = new URLSearchParams(window.location.hash.slice(1))
      const token = params.get('invite')
      if (!token) return
      setInvite(token)
      params.delete('invite')
      const fragment = params.size ? '#' + params.toString() : ''
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + fragment)
    }
    captureInvite()
    window.addEventListener('hashchange', captureInvite)
    void check()
    return () => window.removeEventListener('hashchange', captureInvite)
  }, [])

  if (!access) return <main id="main" className="sign-in-page wrap">
    <p className="muted" role="status">{failed ? 'The station is temporarily unavailable.' : 'Connecting to Garamut Radio…'}</p>
    {failed && <button className="secondary-button" onClick={() => void check()}>Try again</button>}
  </main>
  if (access.private && (!access.account || invite)) return <SignIn key={invite ?? 'sign-in'} invite={invite} cancelInvite={() => setInvite(null)} signedIn={next => {
    setAccess(next)
    setExpired(false)
    setInvite(null)
  }} message={expired ? 'Your session ended. Sign in to keep listening.' : undefined} />

  return <App key={access.account?.id ?? 'local-preview'} account={access.account} onExpired={() => {
    setExpired(true)
    setAccess({ private: true, account: null })
  }} onSignOut={async () => {
    setAccess(await authRequest('sign-out', {}))
    setExpired(false)
  }} />
}

createRoot(document.getElementById('root')!).render(<BrowserRouter useTransitions={false}><AccessGate /></BrowserRouter>)
