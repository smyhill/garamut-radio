import { AudioLines, ChevronDown, Clock3, Ellipsis, ListMusic, ListPlus, Play, Search, Shuffle, SlidersHorizontal, X } from 'lucide-react'
import { Fragment, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Art, HeartButton, Modal } from './components'
import { CollectionFilters, countFilters, emptyFilters, matchesFilters, normalizeSearch, readFilters } from './collection-filters'
import { shuffled, time, type Track } from './types'
import type { Player } from './player'
import type { ListeningSync } from './listening-sync'
import { PlaylistLibrary } from './playlists'

type Props = {
  tracks: Track[]; player: Player; favorites: string[]; toggle: (id: string) => void
  openQueue: () => void; notify: (message: string) => void
  listening: ListeningSync; savePlaylist: (ids: string[]) => void
  rememberedTrack?: Track; resumePosition: number; resume: () => void
}
const tabs = ['Tracks', 'Albums', 'Artists', 'Favorites', 'Playlists'] as const
const sortFields = { title: 'Track', artist: 'Artist', album: 'Album', year: 'Year', duration: 'Duration', trackNumber: 'Track number' } as const
type Sort = keyof typeof sortFields
const compare = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

function AlbumGrid({ albums, showArtist = true }: { albums: Track[]; showArtist?: boolean }) {
  return <div className="release-grid">
    {albums.map(track => <Link to={'/albums/' + track.albumId} className="release-card" key={track.albumId}>
      <Art track={track} /><strong>{track.album}</strong><span>{[showArtist ? (track.albumArtist || track.artist) : '', track.year].filter(Boolean).join(' · ')}</span>
    </Link>)}
  </div>
}

function ArtistPage({ artist, tracks, backTo }: { artist: string; tracks: Track[]; backTo: string }) {
  const albums = [...new Map(tracks.filter(track => track.artist === artist)
    .map(track => [track.albumId, track])).values()]
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || compare.compare(a.album, b.album))
  return <main className="artist-page wrap" id="main">
    <Link className="back" to={backTo}>← Artists</Link>
    <h1>{artist}</h1>
    {albums.length > 0 ? <section aria-labelledby="artist-albums">
      <h2 id="artist-albums">Albums</h2>
      <AlbumGrid albums={albums} showArtist={false} />
    </section> : <p className="muted" role="status">
      {tracks.length === 0 ? 'Loading the collection…' : 'No albums by this artist are available.'}
    </p>}
  </main>
}

export function CollectionPage(props: Props) {
  const { tracks, player, favorites, openQueue } = props
  const [search, setSearch] = useSearchParams()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const albumsBy = search.get('albumsBy')
  if (albumsBy) {
    const back = new URLSearchParams(search)
    back.delete('albumsBy')
    back.set('view', 'artists')
    return <ArtistPage artist={albumsBy} tracks={tracks} backTo={'/collection?' + back.toString()} />
  }
  const selected = tabs.find(tab => tab.toLowerCase() === search.get('view')) ?? 'Tracks'
  const query = search.get('q') ?? ''
  const rawSort = search.get('sort') ?? ''
  const sort: Sort = Object.hasOwn(sortFields, rawSort) ? rawSort as Sort : 'title'
  const descending = search.get('order') === 'desc'
  const filters = readFilters(search)
  const filterCount = countFilters(filters)

  function change(values: Record<string, string | string[]>, replace = false) {
    const next = new URLSearchParams(search)
    for (const [key, value] of Object.entries(values)) {
      next.delete(key)
      for (const item of typeof value === 'string' ? [value] : value) {
        if (item) next.append(key, item)
      }
    }
    setSearch(next, { replace, preventScrollReset: true })
  }

  function order(field: Sort) {
    change({ sort: field === 'title' ? '' : field, order: sort === field && !descending ? 'desc' : '' })
  }

  const terms = normalizeSearch(query.trim()).split(/\s+/).filter(Boolean)
  const filteredBySearch = tracks.filter(track => {
    const target = normalizeSearch([track.title, track.artist, track.albumArtist, track.album, track.genre, track.year].join(' '))
    return terms.every(term => target.includes(term)) && (selected !== 'Favorites' || favorites.includes(track.id))
  })
  const results = filteredBySearch.filter(track => matchesFilters(track, filters)).sort((a, b) => {
    const left = a[sort]
    const right = b[sort]
    if (left === null || right === null) return left === right ? compare.compare(a.title, b.title) : left === null ? 1 : -1
    const delta = typeof left === 'number' && typeof right === 'number' ? left - right : compare.compare(String(left), String(right))
    return (descending ? -delta : delta) || compare.compare(a.title, b.title)
  })
  const albumCards = [...new Map(results.map(track => [track.albumId, track])).values()]
  const artistCards = [...new Map(results.map(track => [track.artist, track])).values()]
  const artistAlbums = new Map<string, Set<string>>()
  if (selected === 'Artists') {
    for (const track of tracks) {
      const albums = artistAlbums.get(track.artist) ?? new Set()
      albums.add(track.albumId)
      artistAlbums.set(track.artist, albums)
    }
  }

  return <main className="collection-page wrap" id="main">
    <div className="collection-header"><h1>Collection</h1>
      {selected !== 'Playlists' && <div className="search"><Search aria-hidden="true" /><input type="search" placeholder="Search the collection"
        aria-label="Search the collection" value={query} onChange={event => change({ q: event.target.value }, true)} />
        {query && <button className="icon-button" aria-label="Clear search" onClick={() => change({ q: '' }, true)}><X /></button>}
      </div>}
    </div>
    <div className="collection-toolbar">
      <nav className="collection-tabs" aria-label="Collection views">
        {tabs.map(tab => <button key={tab} aria-pressed={selected === tab} onClick={() => change({ view: tab === 'Tracks' ? '' : tab.toLowerCase(), playlist: '' })}>{tab}</button>)}
      </nav>
      {selected !== 'Playlists' && <div className="collection-actions">
        <label className="mobile-sort">
          <select aria-label="Sort tracks" value={sort + (descending ? ':desc' : ':asc')}
            onChange={event => {
              const [field, direction] = event.target.value.split(':')
              change({ sort: field, order: direction === 'desc' ? 'desc' : '' })
            }}>
            {Object.entries(sortFields).flatMap(([field, title]) => ['asc', 'desc'].map(direction =>
              <option key={field + direction} value={field + ':' + direction}>{title} {direction === 'asc' ? '↑' : '↓'}</option>
            ))}
          </select><ChevronDown aria-hidden="true" />
        </label>
        <button className="secondary-button" onClick={() => setFiltersOpen(true)}><SlidersHorizontal /> Filters{filterCount ? ' (' + filterCount + ')' : ''}</button>
        <button className="solid-button" disabled={!results.length} onClick={() => player.playQueue(shuffled(results.map(track => track.id)))}><Shuffle /> Shuffle</button>
      </div>}
    </div>
    {selected === 'Playlists' ? <PlaylistLibrary tracks={tracks} player={player} listening={props.listening} notify={props.notify}
      selected={search.get('playlist')} select={id => change({ playlist: id })} /> : results.length === 0 ? <div className="empty">
      <h2>{selected === 'Favorites' && !favorites.length ? 'Your favorites will appear here' : 'No matching tracks'}</h2>
      <p>{selected === 'Favorites' && !favorites.length ? 'Tap a heart to save a track from the collection or the radio.' : 'Try another search or clear the filters.'}</p>
      {(query || filterCount > 0) && <button className="secondary-button" onClick={() => change({ q: '', ...emptyFilters })}>Clear search and filters</button>}
    </div> : selected === 'Albums' ? <AlbumGrid albums={albumCards} /> : selected === 'Artists' ? <div className="release-grid">
      {artistCards.map(track => {
        const next = new URLSearchParams(search)
        next.set('albumsBy', track.artist)
        const count = artistAlbums.get(track.artist)?.size ?? 0
        return <Link to={'/collection?' + next.toString()} className="release-card" key={track.artist}>
          <Art track={track} /><strong>{track.artist}</strong>
          <span>{count} {count === 1 ? 'album' : 'albums'}</span>
        </Link>
      })}
    </div> : <TrackTable {...props} rows={results} sort={sort} descending={descending} order={order} />}
    {selected !== 'Playlists' && <div className="collection-summary">
      <span>{results.length} {results.length === 1 ? 'track' : 'tracks'} · {time(results.reduce((total, track) => total + track.duration, 0))}</span>
      {player.mode !== 'collection' && props.rememberedTrack && <>
        <button className="secondary-button" onClick={props.resume} title={props.rememberedTrack.title + ' · ' + time(props.resumePosition)}><Play /> Resume collection</button>
        {player.queue.ids.length > 0 && <button className="icon-button" aria-label="Open saved queue" onClick={openQueue}><ListMusic /></button>}
      </>}
    </div>}
    {filtersOpen && <CollectionFilters tracks={tracks} initial={filters}
      matchingCount={selection => filteredBySearch.filter(track => matchesFilters(track, selection)).length}
      apply={selection => { change(selection); setFiltersOpen(false) }}
      close={() => setFiltersOpen(false)} />}
  </main>
}

function TrackTable({ rows, player, favorites, toggle, notify, sort, descending, order, groupDiscs, savePlaylist }: Props & {
  rows: Track[]; sort?: Sort; descending?: boolean; order?: (field: Sort) => void; groupDiscs?: boolean
}) {
  const [menu, setMenu] = useState<Track | null>(null)
  const selected = player.mode === 'radio' ? player.radioTrack : player.mode === 'collection' ? player.activeTrack : undefined
  function header(field: Sort) {
    const active = sort === field
    return <th scope="col" className={'col-' + field}
      aria-sort={active ? (descending ? 'descending' : 'ascending') : undefined}>
      {order ? <button aria-label={'Sort by ' + sortFields[field].toLowerCase()} onClick={() => order(field)}>
        {field === 'duration' ? <Clock3 size={18} /> : sortFields[field]}
        {active && <span aria-hidden="true">{descending ? ' ↓' : ' ↑'}</span>}
      </button> : sortFields[field]}
    </th>
  }

  return <>
    <table className="track-table" aria-label="Tracks">
      <thead><tr><th scope="col" className="play-col"><span className="sr-only">Play</span></th>
        {header('title')}{header('artist')}{header('album')}{header('year')}{header('duration')}
        <th scope="col" className="row-actions"><span className="sr-only">Actions</span></th>
      </tr></thead>
      <tbody>
        {rows.map((track, index) => {
          const current = selected?.id === track.id
          const play = () => player.playQueue(rows.map(item => item.id), index)
          return <Fragment key={track.id}>
            {groupDiscs && track.discNumber !== rows[index - 1]?.discNumber && <tr className="disc-divider"><th colSpan={7} scope="row">Disc {track.discNumber}</th></tr>}
            <tr className={current ? 'current-row' : ''}>
            <td className="play-col">
              <button className="icon-button row-play" aria-label={'Play ' + track.title} onClick={play}>
                {current ? <AudioLines /> : <Play fill="currentColor" />}
              </button>
            </td>
            <td className="col-title"><button className="track-name" aria-label={'Play from ' + track.title} onClick={play}>
              <Art track={track} /><span><strong>{track.title}</strong><small>{track.artist}</small></span>
            </button></td>
            <td className="col-artist">{track.artist}</td>
            <td className="col-album"><Link to={'/albums/' + track.albumId}>{track.album}</Link></td>
            <td className="col-year">{track.year ?? '–'}</td><td className="col-duration">{time(track.duration)}</td>
            <td className="row-actions"><HeartButton track={track} favorites={favorites} toggle={toggle} />
              <button className="icon-button" aria-label={'More options for ' + track.title} onClick={() => setMenu(track)}><Ellipsis /></button></td>
            </tr>
          </Fragment>
        })}
      </tbody>
    </table>
    {menu && <Modal title={menu.title} close={() => setMenu(null)}>
      <div className="track-menu">
        <button className="secondary-button" onClick={() => { player.playQueue([menu.id]); setMenu(null) }}><Play /> Play just this</button>
        <button className="secondary-button" onClick={() => { player.addToQueue(menu.id, true); notify(menu.title + ' will play next in your collection queue'); setMenu(null) }}>Play next</button>
        <button className="secondary-button" onClick={() => { player.addToQueue(menu.id); notify(menu.title + ' added to queue'); setMenu(null) }}>Add to queue</button>
        <button className="secondary-button" onClick={() => { savePlaylist([menu.id]); setMenu(null) }}><ListPlus /> Add to playlist</button>
        <Link to={'/albums/' + menu.albumId} className="secondary-button" onClick={() => setMenu(null)}>Go to album</Link>
      </div>
    </Modal>}
  </>
}

export function AlbumPage(props: Props) {
  const { id } = useParams()
  const rows = props.tracks.filter(track => track.albumId === id).sort((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber)
  const first = rows[0]
  return <main className="album-page wrap" id="main">
    <Link className="back" to="/collection">← Collection</Link>
    {first ? <>
      <div className="album-header"><Art track={first} />
        <div className="album-details"><h1>{first.album}</h1><p className="muted">{[first.albumArtist || first.artist, first.year].filter(Boolean).join(' · ')}</p>
          <div className="album-actions">
            <button className="solid-button" onClick={() => props.player.playQueue(rows.map(track => track.id))}><Play fill="currentColor" /> Play album</button>
            <button className="secondary-button" onClick={() => props.savePlaylist(rows.map(track => track.id))}><ListPlus /> Save to playlist</button>
          </div>
        </div></div>
      <TrackTable {...props} rows={rows} groupDiscs={new Set(rows.map(track => track.discNumber)).size > 1} />
    </> : <p className="muted">This album is unavailable.</p>}
  </main>
}
