import { ArrowDown, ArrowUp, ListPlus, Music2, Play, Plus, Shuffle, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Art, Modal } from './components'
import { normalizeSearch } from './collection-filters'
import { newPlaylistId, type ListeningSync } from './listening-sync'
import type { ListeningAction, Playlist } from '../shared/listening.mjs'
import type { Player } from './player'
import { shuffled, type Track } from './types'

function usePlaylistAction(listening: ListeningSync) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function save(action: ListeningAction, after?: () => void) {
    if (busy) return
    setBusy(true)
    setProblem('')
    try { await listening.change(action); after?.() } catch (error) { setProblem((error as Error).message) } finally { setBusy(false) }
  }
  return { save, busy, problem }
}

export function PlaylistPicker({ ids, listening, close, notify }: {
  ids: string[]; listening: ListeningSync; close: () => void; notify: (message: string) => void
}) {
  const [name, setName] = useState('')
  const { save, busy, problem } = usePlaylistAction(listening)
  const playlists = listening.state.playlists
  function done() { notify('Saved to playlist.'); close() }

  return <Modal title={ids.length ? 'Save to playlist' : 'New playlist'} close={() => { if (!busy) close() }}>
    {ids.length > 0 && playlists.length > 0 && <ul className="playlist-picker">
      {playlists.map(playlist => <li key={playlist.id}><button className="secondary-button" disabled={busy || ids.every(id => playlist.ids.includes(id))}
        onClick={() => void save({ type: 'add', id: playlist.id, ids }, done)}><ListPlus aria-hidden="true" /> {playlist.name}</button></li>)}
    </ul>}
    <form className="listener-link" onSubmit={event => {
      event.preventDefault()
      if (name.trim()) void save({ type: 'create', id: newPlaylistId(), name: name.trim(), ids }, done)
    }}>
      <label>Playlist name<input value={name} maxLength={80} required placeholder="New playlist name" onChange={event => setName(event.target.value)} /></label>
      <button className="solid-button" type="submit" disabled={busy || !name.trim()}>Create playlist</button>
    </form>
    {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
  </Modal>
}

export function PlaylistLibrary({ listening, player, tracks, selected, select, notify }: {
  listening: ListeningSync; player: Player; tracks: Track[]; selected: string | null
  select: (id: string) => void; notify: (message: string) => void
}) {
  const [creating, setCreating] = useState(false)
  const playlists = listening.state.playlists
  const current = playlists.find(playlist => playlist.id === selected)
  const trackMap = new Map(tracks.map(track => [track.id, track]))
  return current ? <PlaylistDetail key={current.id} playlist={current} listening={listening} player={player} tracks={tracks}
    trackMap={trackMap} back={() => select('')} notify={notify} /> : <section aria-label="Saved playlists" className="playlist-library">
    <div className="collection-summary">
      <h2>Saved playlists</h2><button className="solid-button" onClick={() => setCreating(true)}><Plus aria-hidden="true" /> New playlist</button>
    </div>
    {playlists.length ? <ul className="artwork-list">
      {playlists.map(playlist => <li key={playlist.id}>
        <div className="playlist-cover" aria-hidden="true">{playlist.ids[0] && trackMap.has(playlist.ids[0]) ? <Art track={trackMap.get(playlist.ids[0])} /> : <Music2 />}</div>
        <div><strong>{playlist.name}</strong><span>{playlist.ids.length} {playlist.ids.length === 1 ? 'track' : 'tracks'}</span></div>
        <button className="secondary-button" aria-label={'Open playlist ' + playlist.name} onClick={() => select(playlist.id)}>Open</button>
      </li>)}
    </ul> : <p className="muted">Create a playlist here or save a track from the collection.</p>}
    {creating && <PlaylistPicker ids={[]} listening={listening} close={() => setCreating(false)} notify={notify} />}
  </section>
}

function PlaylistDetail({ playlist, listening, player, tracks, trackMap, back, notify }: {
  playlist: Playlist; listening: ListeningSync; player: Player; tracks: Track[]; trackMap: Map<string, Track>; back: () => void; notify: (message: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState(playlist.name)
  const [query, setQuery] = useState('')
  const { save, busy, problem } = usePlaylistAction(listening)
  const ids = playlist.ids.filter(id => trackMap.has(id))
  const key = normalizeSearch(query.trim())
  const matches = adding && key ? tracks.filter(track => !playlist.ids.includes(track.id) &&
    normalizeSearch([track.title, track.artist, track.album].join(' ')).includes(key)).slice(0, 20) : []
  function rename(event: FormEvent) {
    event.preventDefault()
    if (name.trim()) void save({ type: 'rename', id: playlist.id, name: name.trim() }, () => setEditing(false))
  }

  return <section className="playlist-library" aria-label={playlist.name + ' playlist'}>
    <button className="back playlist-back" onClick={back}>← Saved playlists</button>
    <div className="playlist-heading"><h2>{playlist.name}</h2><p className="muted">{ids.length} {ids.length === 1 ? 'track' : 'tracks'}</p></div>
    <div className="listener-actions">
      <button className="solid-button" disabled={!ids.length} onClick={() => player.playQueue(ids)}><Play aria-hidden="true" /> Play playlist</button>
      <button className="secondary-button" disabled={ids.length < 2} onClick={() => player.playQueue(shuffled(ids))}><Shuffle aria-hidden="true" /> Shuffle playlist</button>
      <button className="secondary-button" onClick={() => setAdding(true)}><Plus aria-hidden="true" /> Add tracks</button>
      <button className="secondary-button" onClick={() => { setName(playlist.name); setEditing(true) }}>Edit playlist</button>
    </div>
    {problem && !adding && !editing && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
    <ol className="playlist-tracks">
      {ids.map((id, index) => {
        const track = trackMap.get(id)!
        return <li className="queue-row" key={id}>
          <button className="track-name" onClick={() => player.playQueue(ids, index)} aria-label={'Play ' + track.title}>
            <Art track={track} /><span><strong>{track.title}</strong><small>{track.artist}</small></span>
          </button>
          <div className="queue-edit">
            <button className="icon-button" disabled={busy || index === 0} aria-label={'Move ' + track.title + ' earlier'}
              onClick={() => void save({ type: 'move', id: playlist.id, trackId: track.id, direction: -1 })}><ArrowUp /></button>
            <button className="icon-button" disabled={busy || index === ids.length - 1} aria-label={'Move ' + track.title + ' later'}
              onClick={() => void save({ type: 'move', id: playlist.id, trackId: track.id, direction: 1 })}><ArrowDown /></button>
            <button className="icon-button" disabled={busy} aria-label={'Remove ' + track.title + ' from playlist'}
              onClick={() => void save({ type: 'remove', id: playlist.id, trackId: track.id })}><X /></button>
          </div>
        </li>
      })}
    </ol>
    {!ids.length && <p className="muted">Add a track to start this playlist.</p>}
    {adding && <Modal title="Add tracks" close={() => { if (!busy) setAdding(false) }}>
      <label className="search"><input type="search" aria-label="Search tracks to add" placeholder="Search tracks to add" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {key && !matches.length && <p className="muted cover-feedback">No matching tracks to add.</p>}
      <ul className="playlist-picker">{matches.map(track => <li key={track.id}>
        <button className="secondary-button" disabled={busy} aria-label={'Add ' + track.title} onClick={() => void save({ type: 'add', id: playlist.id, ids: [track.id] }, () => notify(track.title + ' added.'))}>
          <Plus aria-hidden="true" /> {track.title} · {track.artist}
        </button></li>)}</ul>
      {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
    </Modal>}
    {editing && <Modal title="Edit playlist" close={() => { if (!busy) setEditing(false) }}>
      <form className="listener-link" onSubmit={rename}>
        <label>Playlist name<input value={name} maxLength={80} required onChange={event => setName(event.target.value)} /></label>
        <button className="solid-button" type="submit" disabled={busy || !name.trim()}>Save name</button>
      </form>
      <details className="playlist-delete"><summary>Delete playlist</summary><p className="muted">This removes the saved playlist and leaves its tracks in the collection.</p>
        <button className="secondary-button" disabled={busy} onClick={() => void save({ type: 'delete', id: playlist.id }, () => { back(); notify('Playlist deleted.') })}>Delete this playlist</button>
      </details>
      {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
    </Modal>}
  </section>
}
