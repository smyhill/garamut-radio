import { Disc3, Pencil, Radio, Search } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { adminRequest, albumApi, type AdminAlbum, type Snapshot } from './admin-data'
import { normalizeSearch } from './collection-filters'
import { Modal } from './components'

type Changes = { album?: string; albumArtist?: string; year?: string; genre?: string }

export function AdminAlbums({ albums, disabled, busyChanged, changed }: {
  albums: AdminAlbum[]; disabled: boolean; busyChanged: (busy: boolean) => void; changed: (snapshot: Snapshot) => void
}) {
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const match = normalizeSearch(query.trim())
  const visible = albums.filter(album => normalizeSearch(album.album + ' ' + album.albumArtist).includes(match))
  const editing = albums.find(album => album.id === openId)
  return <section className="admin-library" aria-labelledby="manage-albums">
    <div className="admin-library-header"><h2 id="manage-albums">Manage albums</h2>
      <label className="search"><Search aria-hidden="true" /><input type="search" placeholder="Find an album" aria-label="Find an album"
        value={query} onChange={event => setQuery(event.target.value)} /></label>
    </div>
    {visible.length ? <ul className="artwork-list admin-album-list">{visible.map(album => <li key={album.id}>
      {album.art ? <img className="art" src={album.art} alt="" loading="lazy" /> : <span className="art no-cover"><Disc3 aria-hidden="true" /></span>}
      <div><strong>{album.album}</strong><span>{album.albumArtist} · {album.trackCount} {album.trackCount === 1 ? 'track' : 'tracks'}
        {' · '}{album.rotationCount} in rotation</span></div>
      <button className="secondary-button" disabled={disabled} aria-label={'Manage album ' + album.album} onClick={() => setOpenId(album.id)}>
        <Pencil aria-hidden="true" /> Manage
      </button>
    </li>)}</ul> : <p className="muted artwork-summary">No matching albums.</p>}
    {editing && <AlbumEditor key={editing.id} album={editing} busyChanged={busyChanged} changed={changed} close={() => setOpenId(null)} />}
  </section>
}

function AlbumEditor({ album, close, busyChanged, changed }: {
  album: AdminAlbum; close: () => void; busyChanged: (busy: boolean) => void; changed: (snapshot: Snapshot) => void
}) {
  const [draft, setDraft] = useState<Changes>({})
  const [revision, setRevision] = useState(album.revision)
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')

  async function submit(path: string, method: 'PATCH' | 'PUT', payload: object, after: (result: Snapshot) => void) {
    if (working) return
    setWorking(true)
    busyChanged(true)
    setProblem('')
    setNotice('')
    try {
      const result = await adminRequest(albumApi(album.id) + path, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      changed(result)
      after(result)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setWorking(false)
      busyChanged(false)
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    void submit('', 'PATCH', { revision, ...draft }, result => {
      setRevision(result.albums.find(item => item.id === album.id)?.revision ?? revision)
      setDraft({})
      setNotice('Album details saved across all tracks.')
    })
  }

  return <Modal title="Manage album" close={() => { if (!working) close() }}>
    <h3>{album.album}</h3><p className="muted artwork-summary">{album.trackCount} {album.trackCount === 1 ? 'track' : 'tracks'} across {album.discs} {album.discs === 1 ? 'disc' : 'discs'}</p>
    <div className="album-rotation">
      <p><Radio aria-hidden="true" /> {album.rotationCount} of {album.trackCount} tracks in rotation</p>
      <div className="album-rotation-actions">
        <button className="secondary-button" disabled={working || album.rotationCount === album.trackCount}
          onClick={() => void submit('/rotation', 'PUT', { enabled: true }, () => setNotice('All tracks added to radio rotation.'))}>Add all to rotation</button>
        <button className="secondary-button" disabled={working || album.rotationCount === 0}
          onClick={() => void submit('/rotation', 'PUT', { enabled: false }, () => setNotice('All tracks removed from radio rotation.'))}>Remove all from rotation</button>
      </div>
    </div>
    <form onSubmit={save}>
      <div className="track-editor-fields">
        <label>Album title<input required value={draft.album ?? album.album} maxLength={180} onChange={event => setDraft({ ...draft, album: event.target.value })} /></label>
        <label>Album artist<input required value={draft.albumArtist ?? album.albumArtist} maxLength={180} onChange={event => setDraft({ ...draft, albumArtist: event.target.value })} /></label>
        <label>Year<input type="number" min="1" max="9999" value={draft.year ?? album.year ?? ''} placeholder={album.year === undefined ? 'Mixed years' : ''}
          onChange={event => setDraft({ ...draft, year: event.target.value })} /></label>
        <label>Genre<input value={draft.genre ?? album.genre ?? ''} placeholder={album.genre === undefined ? 'Mixed genres' : ''}
          maxLength={180} onChange={event => setDraft({ ...draft, genre: event.target.value })} /></label>
      </div>
      <div className="dialog-actions">
        <button type="button" className="secondary-button" disabled={working} onClick={close}>Close</button>
        <button type="submit" className="solid-button" disabled={working || !Object.keys(draft).length}>Save album details</button>
      </div>
    </form>
    {notice && <p className="muted cover-feedback" role="status">{notice}</p>}
    {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
  </Modal>
}
