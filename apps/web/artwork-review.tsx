import { Image, ImagePlus, Search } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { adminRequest, albumApi, coverBody, type AdminAlbum, type Snapshot } from './admin-data'
import { Modal } from './components'

function ArtworkImage({ src, alt }: { src: string | null; alt: string }) {
  return src ? <img className="art" src={src} alt={alt} /> : <span className="art no-cover" aria-label={alt} role="img"><Image aria-hidden="true" /></span>
}

export function ArtworkReview({ albums, disabled, busyChanged, changed }: {
  albums: AdminAlbum[]; disabled: boolean; busyChanged: (busy: boolean) => void; changed: (snapshot: Snapshot) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const missing = albums.filter(album => !album.art)
  const current = albums.find(album => album.id === editing)
  const visible = showAll ? albums : missing

  return <section className="admin-artwork" aria-labelledby="artwork-review">
    <div className="admin-library-header"><h2 id="artwork-review">Artwork review</h2>
      {albums.length > 0 && <button className="secondary-button" onClick={() => setShowAll(value => !value)}>{showAll ? 'Show missing' : 'Show all albums'}</button>}
    </div>
    {missing.length === 0 && <p className="muted artwork-summary">All albums have cover art.</p>}
    {visible.length > 0 && <ul className="artwork-list">
      {visible.map(album => <li key={album.id}>
        <ArtworkImage src={album.art} alt={album.art ? '' : 'Missing cover'} />
        <div><strong>{album.album}</strong><span>{album.albumArtist} · {album.discs} {album.discs === 1 ? 'disc' : 'discs'}</span>
          {!album.art && <span>{album.candidates.length ? `${album.candidates.length} ${album.candidates.length === 1 ? 'cover to review' : 'covers to review'}` : 'Missing cover'}</span>}</div>
        <button className="secondary-button" disabled={disabled} aria-label={'Review artwork for ' + album.album}
          onClick={() => setEditing(album.id)}>{album.art ? 'Edit cover' : 'Review'}</button>
      </li>)}
    </ul>}
    {current && <CoverEditor key={current.id} album={current} close={() => setEditing(null)} busyChanged={busyChanged} changed={changed} />}
  </section>
}

function CoverEditor({ album, close, busyChanged, changed }: {
  album: AdminAlbum; close: () => void; busyChanged: (busy: boolean) => void; changed: (snapshot: Snapshot) => void
}) {
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [cover, setCover] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const path = albumApi(album.id)

  useEffect(() => {
    if (!cover) { setPreview(null); return }
    const url = URL.createObjectURL(cover)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [cover])

  async function act(action: () => Promise<Snapshot>, saving: boolean) {
    setBusy(true)
    busyChanged(true)
    setProblem('')
    setNotice('')
    try {
      const result = await action()
      changed(result)
      if (saving) close()
      else {
        const next = result.albums.find(item => item.id === album.id)
        setNotice(next && next.candidates.length > album.candidates.length ? 'Cover suggestions are ready for review.' : 'No new covers found. You can upload one below.')
      }
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
      busyChanged(false)
    }
  }

  function replace(event: FormEvent) {
    event.preventDefault()
    if (cover && !busy) void act(() => adminRequest(path + '/artwork', { method: 'PUT', body: coverBody(cover) }), true)
  }

  return <Modal title="Review artwork" close={() => { if (!busy) close() }}>
    <div className="cover-review-header"><ArtworkImage src={album.art} alt={album.art ? 'Current album cover' : 'Missing cover'} />
      <div><h3>{album.album}</h3><p className="muted">{album.albumArtist} · {album.trackCount} {album.trackCount === 1 ? 'track' : 'tracks'}</p></div></div>
    {album.candidates.length > 0 && <ul className="cover-candidates" aria-label="Cover suggestions">{album.candidates.map(candidate => <li key={candidate.id}>
      <ArtworkImage src={candidate.url} alt={candidate.label} />
      <span className="muted">{candidate.label}</span>
      <button className="secondary-button" disabled={busy || album.art?.endsWith('?v=' + candidate.id)} onClick={() => void act(() => adminRequest(path + '/artwork', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ candidateId: candidate.id }),
      }), true)}>{album.art?.endsWith('?v=' + candidate.id) ? 'Current cover' : 'Approve cover'}</button>
    </li>)}</ul>}
    <button className="secondary-button" disabled={busy} onClick={() => void act(() => adminRequest(path + '/lookup', { method: 'POST' }), false)}>
      <Search aria-hidden="true" /> Find covers online
    </button>
    {busy && <p className="muted cover-feedback" role="status">Working…</p>}
    {notice && <p className="muted cover-feedback" role="status">{notice}</p>}
    {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
    <form className="cover-replace" onSubmit={replace}>
      <div className="track-editor-cover">
        {preview && <ArtworkImage src={preview} alt="Replacement cover preview" />}
        <label><ImagePlus aria-hidden="true" /> Upload a cover
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => setCover(event.target.files?.[0] ?? null)} />
          <small>JPEG, PNG or WebP up to 10 MB. Applies to every disc of this album.</small>
        </label>
      </div>
      <div className="dialog-actions"><button type="button" className="secondary-button" onClick={close} disabled={busy}>Close</button>
        <button type="submit" className="solid-button" disabled={!cover || busy}>Save cover</button></div>
    </form>
  </Modal>
}
