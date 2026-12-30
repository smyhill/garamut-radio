import { Play, Square } from 'lucide-react'
import { useEffect, useState, type PointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { Art, HeartButton, Status, Volume } from './components'
import type { Player } from './player'
import type { Station, Track } from './types'
import { RadioWaveform } from './waveform'

function ago(seconds: number) {
  if (seconds < 60) return 'Just played'
  const minutes = Math.floor(seconds / 60)
  return minutes + ' min ago'
}

function pointerFraction(event: PointerEvent<HTMLElement>) {
  if ((event.pointerType !== 'mouse' && event.pointerType !== 'pen') ||
      !window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)').matches) return
  const bounds = event.currentTarget.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return
  const clamp = (fraction: number) => Math.max(0, Math.min(1, fraction))
  return {
    x: clamp((event.clientX - bounds.left) / bounds.width),
    y: clamp((event.clientY - bounds.top) / bounds.height),
  }
}

function followLight(event: PointerEvent<HTMLElement>) {
  const point = pointerFraction(event)
  if (!point) return
  const { style } = event.currentTarget
  style.setProperty('--light-x', (point.x * 100).toFixed(2) + '%')
  style.setProperty('--light-y', (point.y * 100).toFixed(2) + '%')
}

function tiltSleeve(event: PointerEvent<HTMLDivElement>) {
  const point = pointerFraction(event)
  if (!point) return
  const { style } = event.currentTarget
  style.setProperty('--sleeve-x', ((1 - point.y * 2) * 6).toFixed(2) + 'deg')
  style.setProperty('--sleeve-y', ((point.x * 2 - 1) * 8).toFixed(2) + 'deg')
}

function resetSleeve(event: PointerEvent<HTMLDivElement>) {
  event.currentTarget.style.removeProperty('--sleeve-x')
  event.currentTarget.style.removeProperty('--sleeve-y')
}

function RadioSleeve({ track, nextArt }: { track?: Track; nextArt?: string }) {
  const [recordOut, setRecordOut] = useState(false)
  const [cover, setCover] = useState<{ current?: Track; outgoing?: Track }>(() => ({ current: track }))
  const current = cover.current

  useEffect(() => {
    if (!nextArt) return
    const next = new Image()
    next.src = nextArt
  }, [nextArt])

  useEffect(() => {
    if (track === current) return
    if (!track || !current || track.albumId === current.albumId || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setCover({ current: track })
      return
    }
    let cancelled = false
    const image = new Image()
    image.src = track.art
    const start = () => { if (!cancelled) setCover({ current: track, outgoing: current }) }
    const deadline = window.setTimeout(start, 650)
    void image.decode().then(start, start).finally(() => window.clearTimeout(deadline))
    return () => { cancelled = true; window.clearTimeout(deadline) }
  }, [track, current])

  useEffect(() => {
    if (!cover.outgoing) return
    const timer = window.setTimeout(() => setCover({ current }), 500)
    return () => window.clearTimeout(timer)
  }, [cover.outgoing, current])

  return <div className={'record-sleeve' + (recordOut ? ' record-out' : '')}
    onPointerMove={tiltSleeve} onPointerLeave={resetSleeve} onPointerCancel={resetSleeve}>
    <div className="sleeve-motion">
      <div className="vinyl" aria-hidden="true"><i /></div>
      <button type="button" className="sleeve-cover" onPointerMove={followLight}
        aria-label="Slide record out" aria-pressed={recordOut} title={recordOut ? 'Slide record in' : 'Slide record out'}
        onClick={() => setRecordOut(value => !value)} disabled={!track}>
        <Art key={current?.albumId} track={current} className={cover.outgoing ? 'sleeve-entering' : ''} />
        {cover.outgoing && <span className="sleeve-leaving" key={cover.outgoing.albumId + '-leaving'} aria-hidden="true"
          style={{ backgroundImage: 'url(' + JSON.stringify(cover.outgoing.art) + ')' }} />}
      </button>
    </div>
  </div>
}

export function RadioPage({ station, player, tracks, favorites, toggle }: {
  station: Station | null; player: Player; tracks: Track[]; favorites: string[]; toggle: (id: string) => void
}) {
  const track = player.radioTrack
  const title = track?.title ?? 'Garamut Radio'
  const tuned = player.mode === 'radio' && player.status !== 'error'
  const state = player.mode === 'radio' ? player.status : 'paused'
  const live = station?.status === 'live'
  const label = station?.rotationEmpty ? 'Off air' : state === 'error' ? 'Try again' : tuned ? 'Stop radio' : player.mode === 'collection' ? 'Join live' : 'Tune in'
  const stationLabel = state === 'loading' ? 'Tuning in' : state === 'waiting' ? 'Reconnecting' :
    state === 'error' ? 'Stream unavailable' : live ? 'On air' : station?.status === 'offline' ? 'Off air' : 'Starting station'
  const recent = (station?.plays ?? []).filter(play => play.end <= (player.currentPlay?.start ?? 0) + 1)
    .slice(-5).reverse()
  const playEnd = player.currentPlay?.end
  const nextPlay = playEnd === undefined ? undefined : station?.plays.find(play => play.start >= playEnd)
  const nextTrack = tracks.find(item => item.id === nextPlay?.trackId)
  return <main className="radio-page wrap" id="main">
    <section className="receiver" aria-label="Garamut Radio broadcast">
      <div className="radio-info">
        <div role="status"><Status text={stationLabel} live={stationLabel === 'On air'} /></div>
        <div className="song-details" aria-live="polite" aria-atomic="true">
          <h1 className="track-title" onPointerMove={followLight}>
            <span className="track-title-text">{title}</span>
            <span className="track-title-sheen" aria-hidden="true">{title}</span>
          </h1>
          {track && <><p className="radio-artist">
            <Link to={'/collection?' + new URLSearchParams({ view: 'artists', albumsBy: track.artist })}>{track.artist}</Link>
          </p><p className="album-note">
            <Link to={'/albums/' + track.albumId}>{track.album}</Link>{track.year && <><span aria-hidden="true">·</span>{track.year}</>}
          </p></>}
          {!track && <p className="album-note">{station?.rotationEmpty ? 'There are no tracks in rotation.' : station?.status === 'offline' ? 'The station is getting ready.' : 'Live from the collection.'}</p>}
        </div>
        <div className="hero-controls">
          <button className="tune" disabled={station?.rotationEmpty} onClick={() => tuned ? player.stop() : player.tuneIn()}>
            <span className="play-disc">{tuned ? <Square fill="currentColor" /> : <Play fill="currentColor" />}</span>
            <span>{label}</span>
          </button>
          {track && <HeartButton track={track} favorites={favorites} toggle={toggle} />}
          <Volume player={player} />
        </div>
      </div>
      <RadioSleeve track={track} nextArt={nextTrack?.albumId !== track?.albumId ? nextTrack?.art : undefined} />
    </section>
    <RadioWaveform player={player} previous={recent[0]} />
    <section className="recent" aria-labelledby="recent-title">
      <h2 id="recent-title">Recently played</h2>
      {recent.length === 0 && <p className="muted">The first track will appear here after it airs.</p>}
      {recent.map(play => {
        const item = tracks.find(candidate => candidate.id === play.trackId)
        return item && <div className="recent-row" key={play.start}>
          <Link className="recent-link" to={'/albums/' + item.albumId}><Art track={item} />
            <span><strong>{item.title}</strong><small>{item.artist}</small></span>
          </Link>
          <span className="ago">{ago(((station?.serverTime ?? play.end) - play.end) / 1000)}</span>
          <HeartButton track={item} favorites={favorites} toggle={toggle} />
        </div>
      })}
    </section>
    <div className="radio-landscape" aria-hidden="true">
      <div className="landscape-art" onPointerMove={followLight}><img src="/ridge.png" alt="" /></div>
    </div>
  </main>
}
