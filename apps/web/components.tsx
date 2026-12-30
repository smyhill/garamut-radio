import { ArrowDown, ArrowUp, Heart, ListMusic, Pause, Play, Radio, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Square, Volume2, VolumeX, X } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { time, type Track } from './types'
import type { Player } from './player'

export function Art({ track, className = '' }: { track?: Track; className?: string }) {
  return track
    ? <img className={'art ' + className} src={track.art} alt={track.album + ' cover'} width="960" height="960" />
    : <div className={'art placeholder ' + className} aria-hidden="true"><img src="/garamut.png" alt="" /></div>
}

export function BrandLink() {
  const [burst, setBurst] = useState(0)
  function emitNotes() {
    setBurst(value => value + 1)
  }

  return <Link className="brand" to="/" aria-label="Garamut Radio home"
    onPointerEnter={event => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') emitNotes() }}
    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) emitNotes() }}
    onClick={emitNotes}>
    <span className="brand-mark">
      <img src="/garamut.png" alt="" />
      {burst > 0 && <span className="brand-notes" key={burst} aria-hidden="true"><span>♪</span><span>♫</span><span>♪</span></span>}
    </span>
    Garamut Radio
  </Link>
}

export function HeartButton({ track, favorites, toggle }: { track: Track; favorites: string[]; toggle: (id: string) => void }) {
  const saved = favorites.includes(track.id)
  const [gesture, setGesture] = useState<{ sequence: number; adding: boolean }>()
  return <button type="button" className={'icon-button favorite' + (saved ? ' saved' : '')}
    aria-label={(saved ? 'Remove ' : 'Favorite ') + track.title + (saved ? ' from favorites' : '')}
    aria-pressed={saved} title={saved ? 'Remove from favorites' : 'Add to favorites'}
    onClick={() => {
      setGesture(previous => ({ sequence: (previous?.sequence ?? 0) + 1, adding: !saved }))
      toggle(track.id)
    }}>
    <span aria-hidden="true" key={gesture?.sequence} className={'heart-effect' + (gesture ? (gesture.adding ? ' heart-added' : ' heart-removed') : '')}>
      <Heart fill={saved ? 'currentColor' : 'none'} />
    </span>
  </button>
}

export function Volume({ player }: { player: Player }) {
  const [adjusting, setAdjusting] = useState(false)
  const settleTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(settleTimer.current), [])

  function showFeedback() {
    setAdjusting(true)
    window.clearTimeout(settleTimer.current)
    settleTimer.current = window.setTimeout(() => setAdjusting(false), 330)
  }

  const level = player.volumeAdjustable ? player.volume : 1
  const speakerStyle = {
    '--inner-wave': Math.min(1, 0.38 + level * 1.65),
    '--outer-wave': Math.max(0, Math.min(1, (level - 0.32) / 0.48)),
    '--wave-size': 0.78 + level * 0.22,
  } as CSSProperties

  return <div className={'volume' + (adjusting ? ' adjusting' : '')}>
    <button className="icon-button volume-button" aria-label={player.volume ? 'Mute' : 'Unmute'}
      onClick={() => { showFeedback(); player.toggleMute() }}>
      {player.volume
        ? <Volume2 className="volume-waves" style={speakerStyle} aria-hidden="true" />
        : <VolumeX aria-hidden="true" />}
    </button>
    {player.volumeAdjustable ? <input aria-label="Volume" type="range" min="0" max="1" step=".01" value={player.volume}
      aria-valuetext={Math.round(player.volume * 100) + '%'}
      style={{ '--fill': player.volume * 100 + '%' } as CSSProperties}
      onChange={event => { showFeedback(); player.setVolume(Number(event.target.value)) }} />
      : <span className="volume-hint">Use device volume buttons</span>}
  </div>
}

export function Status({ text, live = false }: { text: string; live?: boolean }) {
  return <span className={'station-status' + (live ? ' live' : '')}><i aria-hidden="true" />{text}</span>
}

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const panel = dialog.current
    if (!panel) return
    const opener = document.activeElement
    panel.showModal()
    return () => {
      const active = document.activeElement
      const needsFocus = active === document.body || panel.contains(active)
      if (panel.open) panel.close()
      if (needsFocus && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={dialog} className="dialog" aria-label={title} onCancel={event => {
    event.preventDefault()
    close()
  }} onClick={event => {
    if (event.target === event.currentTarget) {
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) close()
    }
  }}>
    <header><h2>{title}</h2><button autoFocus className="icon-button" aria-label={'Close ' + title.toLowerCase()} onClick={close}><X /></button></header>
    {children}
  </dialog>
}

function SeekBar({ player }: { player: Player }) {
  const slider = useRef<HTMLInputElement>(null)
  const scrubbing = useRef(false)
  const { audio, duration, position, status } = player

  function paint(seconds: number) {
    if (!slider.current) return
    slider.current.value = String(Math.min(seconds, duration))
    slider.current.style.setProperty('--fill', (duration ? Math.min(100, seconds / duration * 100) : 0) + '%')
  }

  useEffect(() => { if (!scrubbing.current) paint(position) }, [position, duration])
  useEffect(() => {
    if (status !== 'playing') return
    let frame = 0
    function draw() {
      if (audio.current && !scrubbing.current) paint(audio.current.currentTime)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [audio, duration, status])

  return <div className="seek">
    <span>{time(position)}</span>
    <input ref={slider} aria-label="Seek track" type="range" min="0" max={duration || 0} step="0.01" defaultValue="0"
      onPointerDown={() => { scrubbing.current = true }}
      onPointerUp={() => { scrubbing.current = false }}
      onPointerCancel={() => { scrubbing.current = false }}
      onBlur={() => { scrubbing.current = false }}
      onChange={event => {
        const seconds = Number(event.currentTarget.value)
        paint(seconds)
        player.seek(seconds)
      }} />
    <span title={status === 'error' ? 'Playback error' : undefined}>{status === 'error' ? '—' : time(duration)}</span>
  </div>
}

export function MiniPlayer({ player, join, showQueue, notify }: { player: Player; join: () => void; showQueue: () => void; notify: (message: string) => void }) {
  const location = useLocation()
  const live = player.mode === 'radio'
  const track = live ? player.radioTrack : player.activeTrack
  if (player.mode === 'idle' || (live && location.pathname === '/')) return null
  const playing = player.status === 'playing' || player.status === 'waiting'
  const liveStatus = player.status === 'error' ? 'Stream unavailable' :
    player.status === 'waiting' ? 'Reconnecting' : player.status === 'loading' ? 'Tuning in' : 'Live radio'
  return <section className={'mini-player ' + (live ? 'mini-live' : 'mini-personal')} aria-label="Playback controls">
    <div className="mini-inner">
      <div className="mini-track">
        <Art track={track} />
        <div><strong>{track?.title ?? 'Garamut Radio'}</strong>
          {live ? <Status live={player.status === 'playing'} text={liveStatus} /> : <span className="mini-artist">{player.status === 'error' ? 'Playback error' : track?.artist}</span>}</div>
      </div>
      {live ? <div className="live-mini-actions">
        <Link to="/" className="return-link">Back to radio</Link>
        <button className="play-disc small" aria-label={player.status === 'error' ? 'Retry radio' : 'Stop radio'}
          onClick={() => player.status === 'error' ? player.tuneIn() : player.stop()}>
          {player.status === 'error' ? <Play fill="currentColor" /> : <Square fill="currentColor" />}
        </button>
      </div> : <>
        <div className="transport">
          <button className="icon-button" aria-label="Previous track" onClick={player.previous}><SkipBack /></button>
          <button className="play-disc small" aria-label={playing ? 'Pause track' : 'Play track'} onClick={player.togglePersonal}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <button className="icon-button" aria-label="Next track"
            disabled={player.repeat !== 'all' && player.queue.index >= player.queue.ids.length - 1}
            onClick={() => player.next()}><SkipForward /></button>
        </div>
        <SeekBar player={player} />
        <div className="mini-options">
          <button className="icon-button mini-shuffle" aria-label="Shuffle queue" title="Shuffle queue" disabled={player.queue.ids.length < 2}
            onClick={() => { player.shuffleQueue(); notify('Queue shuffled.') }}><Shuffle /></button>
          <button className="icon-button" aria-label="Open queue" title="Queue" onClick={showQueue}><ListMusic /></button>
          <button className="icon-button mini-radio-link" aria-label="Back to radio" title="Back to radio" onClick={join}><Radio /></button>
        </div>
      </>}
      <Volume player={player} />
    </div>
  </section>
}

export function QueuePanel({ player, tracks, close, savePlaylist }: { player: Player; tracks: Track[]; close: () => void; savePlaylist: () => void }) {
  const collection = new Map(tracks.map(track => [track.id, track]))
  const queue = player.queue.ids ?? []
  const repeatLabel = { off: 'Repeat off', all: 'Repeat queue', one: 'Repeat track' }[player.repeat]
  return <Modal title="Play queue" close={close}>
    <div className="queue-actions">
      <button className="secondary-button" onClick={player.shuffleUpcoming} disabled={queue.length - player.queue.index < 3}><Shuffle /> Shuffle up next</button>
      <button className="secondary-button" onClick={() => player.setRepeat({ off: 'all', all: 'one', one: 'off' }[player.repeat] as 'all' | 'one' | 'off')}>
        {player.repeat === 'one' ? <Repeat1 /> : <Repeat />} {repeatLabel}
      </button>
      <button className="secondary-button" onClick={savePlaylist} disabled={queue.length === 0 || queue.length > 1000}><ListMusic /> Save queue as playlist</button>
    </div>
    {queue.length === 0 && <p className="muted">Add a track from the collection to start a queue.</p>}
    {queue.slice(player.queue.index).map((id, i) => {
      const track = collection.get(id)
      if (!track) return null
      const offset = i + player.queue.index
      return <div className="queue-row" key={offset}>
        <Art track={track} /><div><strong>{track.title}</strong><small>{i ? track.artist : 'Current track'}</small></div>
        {i > 0 && <div className="queue-edit">
          <button className="icon-button" aria-label={'Move ' + track.title + ' earlier'} disabled={i < 2} onClick={() => player.editUpcoming(offset, 'up')}><ArrowUp /></button>
          <button className="icon-button" aria-label={'Move ' + track.title + ' later'} disabled={offset === queue.length - 1} onClick={() => player.editUpcoming(offset, 'down')}><ArrowDown /></button>
          <button className="icon-button" aria-label={'Remove ' + track.title + ' from queue'} onClick={() => player.editUpcoming(offset, 'remove')}><X /></button>
        </div>}
      </div>
    })}
  </Modal>
}
