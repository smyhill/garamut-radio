import { FolderOpen, ImagePlus, Pencil, Radio, Search, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Art, Modal } from './components'
import { normalizeSearch } from './collection-filters'
import { time } from './types'
import { adminRequest, albumApi, coverBody, type AdminTrack, type Snapshot } from './admin-data'
import { ArtworkReview } from './artwork-review'
import { AdminAlbums } from './admin-albums'
import { AdminInvitations } from './admin-invitations'

type Transfer = { id: number; file: File; status: string; progress?: number; failed?: boolean }
type UploadResult = { albumId: string; albumFolder?: string; duplicate: boolean }
const audioFiles = /\.(?:mp3|flac|wav|m4a|aac|ogg|opus|aif|aiff)$/i
const coverFiles = /\.(?:jpe?g|png|webp)$/i
const frontCover = /^(?:cover|front|folder|album|artwork)(?:[ ._-].*)?\.[^.]+$/i

function transferTrack(file: File, update: (status: string, progress?: number) => void): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/api/admin/tracks')
    request.responseType = 'json'
    request.upload.onprogress = event => {
      if (!event.lengthComputable) return
      const progress = Math.round(event.loaded / event.total * 100)
      update(progress < 100 ? 'Uploading' : 'Reading audio and tags…', progress)
    }
    request.onload = () => {
      if (request.status === 201) resolve(request.response)
      else reject(Error(request.response?.message ?? 'The upload failed. Try again.'))
    }
    request.onerror = () => reject(Error('Connection lost. Try this upload again.'))
    const body = new FormData()
    if (file.webkitRelativePath) body.append('relativePath', file.webkitRelativePath)
    body.append('audio', file)
    request.send(body)
  })
}

export function AdminPage({ enabled, privatePilot = false }: { enabled: boolean | undefined; privatePilot?: boolean }) {
  const [inviteOpen, setInviteOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [editing, setEditing] = useState<AdminTrack | null>(null)
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [artworkBusy, setArtworkBusy] = useState(false)
  const [rotationEdit, setRotationEdit] = useState<{ id: string; enabled: boolean } | null>(null)
  const [query, setQuery] = useState('')
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const folderPicker = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const running = useRef(false)
  const pauseRequested = useRef(false)
  const [remaining, setRemaining] = useState<File[] | null>(null)
  const resumeContext = useRef<{ files: File[]; folders: Map<string, Set<string>> } | null>(null)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void adminRequest('/tracks', { signal: controller.signal }).then(setSnapshot, error => {
      if (!controller.signal.aborted) setProblem(error.message)
    })
    return () => controller.abort()
  }, [enabled])

  useEffect(() => {
    if (!snapshot?.rotation.pending) return
    const controller = new AbortController()
    const timer = window.setInterval(() => {
      if (!running.current) void adminRequest('/tracks', { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted && !running.current) setSnapshot(result)
      }, () => {})
    }, 1000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [snapshot?.rotation.pending])

  async function upload(files: File[], continuing = false) {
    if (!files.length || running.current) return
    const items = files.filter(file => audioFiles.test(file.name))
    if (!items.length) { setProblem('This selection has no supported audio files.'); return }
    running.current = true
    pauseRequested.current = false
    setRemaining(null)
    setBusy(true)
    setNotice('')
    setProblem('')
    const context = continuing && resumeContext.current ? resumeContext.current : { files, folders: new Map<string, Set<string>>() }
    resumeContext.current = context
    const selected = items.map(file => ({ id: ++sequence.current, file, status: 'Waiting' }))
    setTransfers(selected)
    let uploaded = 0
    let duplicates = 0
    let coverProblems = 0
    let paused = false
    function update(id: number, status: string, progress?: number, failed = false) {
      setTransfers(current => current.map(item => item.id === id ? { ...item, status, progress, failed } : item))
    }
    try {
      for (const [index, item] of selected.entries()) {
        if (pauseRequested.current) {
          paused = true
          const pending = selected.slice(index).map(next => next.file)
          setRemaining(pending)
          setTransfers(current => current.filter(entry => entry.status !== 'Waiting'))
          break
        }
        update(item.id, 'Uploading', 0)
        try {
          const result = await transferTrack(item.file, (status, progress) => update(item.id, status, progress))
          if (result.duplicate) duplicates++
          else uploaded++
          update(item.id, result.duplicate ? 'Already in collection' : 'Added to collection')
          if (result.albumFolder) {
            const parent = item.file.webkitRelativePath.split('/').slice(0, -1).join('/')
            for (const path of new Set([parent, result.albumFolder])) {
              const albums = context.folders.get(path) ?? new Set<string>()
              albums.add(result.albumId)
              context.folders.set(path, albums)
            }
          }
        } catch (error) {
          update(item.id, (error as Error).message, undefined, true)
        }
      }
      if (!paused) {
        const images = new Map<string, File[]>()
        for (const file of context.files) {
          if (!file.webkitRelativePath || !coverFiles.test(file.name)) continue
          const path = file.webkitRelativePath.split('/').slice(0, -1).join('/')
          images.set(path, [...(images.get(path) ?? []), file])
        }
        for (const [path, candidates] of images) {
          const albums = context.folders.get(path)
          if (albums?.size !== 1) continue
          const named = candidates.filter(file => frontCover.test(file.name))
          for (const cover of (named.length ? named : candidates.length === 1 ? candidates : []).slice(0, 3)) {
            try {
              const [id] = albums
              await adminRequest(albumApi(id) + '/candidates', { method: 'POST', body: coverBody(cover) })
            } catch {
              coverProblems++
            }
          }
        }
      }
      setSnapshot(await adminRequest())
      setNotice([uploaded ? uploaded + (uploaded === 1 ? ' track added.' : ' tracks added.') : '',
        duplicates ? duplicates + (duplicates === 1 ? ' duplicate skipped.' : ' duplicates skipped.') : '',
        paused ? 'Import paused.' : ''].filter(Boolean).join(' '))
      if (coverProblems) setProblem('Some folder covers could not be saved. You can upload them in Artwork review.')
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  async function updateRotation(track?: AdminTrack) {
    if (running.current) return
    running.current = true
    if (track) setRotationEdit({ id: track.id, enabled: !track.rotation })
    setProblem('')
    try {
      const next = track ? await adminRequest('/tracks/' + track.id + '/rotation', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !track.rotation }),
      }) : await adminRequest('/rotation/retry', { method: 'POST' })
      setSnapshot(next)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      running.current = false
      setRotationEdit(null)
    }
  }

  if (enabled === undefined) return <main id="main" className="admin-page wrap"><p className="muted">Checking local access…</p></main>
  if (!enabled) return <main id="main" className="admin-page wrap"><h1>Admin</h1>
    <p className="muted">{privatePilot ? 'Sign in with an admin account to manage the library.' : 'Open Garamut Radio on this Mac through localhost to manage the library.'}</p></main>

  const tracks = snapshot?.tracks ?? []
  const isSelected = (track: AdminTrack) => rotationEdit?.id === track.id ? rotationEdit.enabled : track.rotation
  const selectedCount = tracks.filter(isSelected).length
  const visibleTracks = tracks.filter(track =>
    normalizeSearch([track.title, track.artist, track.album, track.genre].join(' ')).includes(normalizeSearch(query.trim()))
  )
  const rotationLabel = !snapshot ? 'Loading rotation…' : selectedCount
    ? selectedCount + (selectedCount === 1 ? ' track in rotation' : ' tracks in rotation') : 'Off air · No tracks in rotation'
  const setAlbumBusy = (value: boolean) => {
    running.current = value
    setArtworkBusy(value)
  }

  return <main className="admin-page wrap" id="main">
    <header className="admin-heading">
      <div><h1>Admin</h1><p className="muted">{privatePilot ? 'Manage the collection, rotation, and membership.' : 'Manage the collection and radio rotation on this Mac.'}</p>
        {privatePilot && <button className="secondary-button admin-invite" onClick={() => setInviteOpen(true)}>Invite a member</button>}
      </div>
      <div className="admin-station" aria-live="polite" data-updating={snapshot?.rotation.pending || Boolean(rotationEdit)}>
        <Radio aria-hidden="true" /><span>{rotationLabel}</span>
        <span className="sr-only">{snapshot?.rotation.pending && 'Preparing the updated rotation…'}</span>
        {snapshot?.rotation.error && <button className="secondary-button" disabled={busy || Boolean(rotationEdit) || artworkBusy} onClick={() => void updateRotation()}>Retry rotation</button>}
      </div>
    </header>
    {inviteOpen && <AdminInvitations close={() => setInviteOpen(false)} />}
    <section className="admin-upload" aria-labelledby="add-music">
      <h2 id="add-music">Add music</h2>
      <div className={'drop-area' + (dragging ? ' dragging' : '')} onDragOver={event => {
        event.preventDefault()
        if (!running.current) setDragging(true)
      }} onDragLeave={() => setDragging(false)} onDrop={event => {
        event.preventDefault()
        setDragging(false)
        void upload([...event.dataTransfer.files])
      }}>
        <Upload aria-hidden="true" />
        <div><strong>Drop audio files here</strong><p>MP3, FLAC, WAV, M4A, AAC, Ogg, Opus or AIFF · Up to 100 MB per track</p></div>
        <input ref={picker} type="file" multiple accept=".mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.aif,.aiff" hidden
          aria-label="Audio files" onChange={event => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void upload(files)
          }} />
        <input ref={element => { folderPicker.current = element; element?.setAttribute('webkitdirectory', '') }} type="file" multiple hidden
          aria-label="Music folder" onChange={event => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void upload(files)
          }} />
        <div className="upload-actions">
          <button className="secondary-button" disabled={busy || artworkBusy} onClick={() => picker.current?.click()}>Choose files</button>
          <button className="solid-button" disabled={busy || artworkBusy} onClick={() => folderPicker.current?.click()}><FolderOpen aria-hidden="true" /> Import folder</button>
        </div>
      </div>
      {transfers.length > 0 && <details className="transfer-summary" open={transfers.length <= 8}>
        <summary>{transfers.filter(item => item.status === 'Added to collection' || item.status === 'Already in collection' || item.failed).length} of {transfers.length} processed</summary>
        <ul className="transfer-list">
        {transfers.map(item => <li key={item.id}>
          <strong>{item.file.name}</strong><span className={item.failed ? 'admin-error' : 'muted'}>{item.status}</span>
          {item.progress !== undefined && <progress max={100} value={item.progress} aria-label={item.file.name + ' upload'} />}
        </li>)}
        </ul>
      </details>}
      {busy && transfers.some(item => item.status === 'Waiting') && <button className="secondary-button import-action" onClick={() => { pauseRequested.current = true }}>Pause after this track</button>}
      {remaining && <button className="secondary-button import-action" disabled={artworkBusy} onClick={() => void upload([
        ...transfers.filter(item => item.failed).map(item => item.file), ...remaining,
      ], true)}>Resume import</button>}
      {!remaining && transfers.some(item => item.failed) && <button className="secondary-button import-action" disabled={busy || artworkBusy}
        onClick={() => void upload(transfers.filter(item => item.failed).map(item => item.file), true)}>Retry failed</button>}
    </section>
    <div className="admin-notices"><p role="status">{notice}</p>{(problem || snapshot?.rotation.error) && <p className="admin-error" role="alert">{problem || snapshot?.rotation.error}</p>}</div>
    {snapshot && <>
      <AdminAlbums albums={snapshot.albums} disabled={busy || Boolean(rotationEdit) || artworkBusy} busyChanged={setAlbumBusy} changed={setSnapshot} />
      <ArtworkReview albums={snapshot.albums} disabled={busy || Boolean(rotationEdit) || artworkBusy} busyChanged={setAlbumBusy} changed={setSnapshot} />
    </>}
    <section className="admin-library" aria-labelledby="manage-tracks">
      <div className="admin-library-header">
        <h2 id="manage-tracks">Manage tracks</h2>
        <div className="search"><Search aria-hidden="true" /><input type="search" value={query} aria-label="Search tracks to manage"
          placeholder="Find a track" onChange={event => setQuery(event.target.value)} />
          {query && <button className="icon-button" aria-label="Clear admin search" onClick={() => setQuery('')}><X /></button>}
        </div>
      </div>
      <ul className="admin-track-list">
        {visibleTracks.map(track => <li key={track.id}>
          <Art track={track} />
          <div className="admin-track-title"><strong>{track.title}</strong><span>{[track.artist, track.album, time(track.duration)].join(' · ')}</span></div>
          <label className="rotation-toggle">
            <input type="checkbox" role="switch" checked={isSelected(track)} aria-label={'Radio rotation for ' + track.title}
              aria-disabled={busy || artworkBusy || Boolean(rotationEdit)} onChange={() => void updateRotation(track)} />
            <span>{isSelected(track) ? 'In rotation' : 'Collection only'}</span>
          </label>
          <button className="secondary-button edit-track" disabled={busy || artworkBusy} aria-label={'Edit ' + track.title} onClick={() => setEditing(track)}>
            <Pencil aria-hidden="true" /><span>Edit</span>
          </button>
        </li>)}
      </ul>
      {snapshot && !visibleTracks.length && <p className="muted">No matching tracks.</p>}
    </section>
    {editing && <TrackEditor track={editing} close={() => setEditing(null)} saved={result => {
      setSnapshot(result)
      setEditing(null)
      setProblem('')
      setNotice('Track details saved.')
    }} />}
  </main>
}

function TrackEditor({ track, close, saved }: { track: AdminTrack; close: () => void; saved: (snapshot: Snapshot) => void }) {
  const [cover, setCover] = useState<File | null>(null)
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    if (!cover) { setPreview(''); return }
    const href = URL.createObjectURL(cover)
    setPreview(href)
    return () => URL.revokeObjectURL(href)
  }, [cover])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const body = new FormData()
    const { cover: _cover, ...details } = Object.fromEntries(form)
    body.append('details', JSON.stringify({ ...details, revision: track.revision }))
    if (cover) body.append('cover', cover)
    setBusy(true)
    setProblem('')
    try {
      saved(await adminRequest('/tracks/' + track.id, { method: 'PUT', body }))
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <Modal title="Edit track" close={() => { if (!busy) close() }}>
    <form className="track-editor" onSubmit={save}>
      <div className="track-editor-cover">
        {preview ? <img className="art" src={preview} alt="New album cover preview" /> : <Art track={track} />}
        <label><ImagePlus aria-hidden="true" /> Album artwork<input type="file" name="cover" accept="image/jpeg,image/png,image/webp"
          onChange={event => setCover(event.target.files?.[0] ?? null)} />
          <small>JPEG, PNG or WebP up to 10 MB. Replacing the cover updates the whole album.</small>
        </label>
      </div>
      <div className="track-editor-fields">
        <label>Title<input name="title" required maxLength={180} defaultValue={track.title} /></label>
        <label>Artist<input name="artist" required maxLength={180} defaultValue={track.artist} /></label>
        <label>Album<input name="album" required maxLength={180} defaultValue={track.album} /></label>
        <label>Album artist<input name="albumArtist" maxLength={180} defaultValue={track.albumArtist} placeholder="Same as track artist" /></label>
        <label>Genre<input name="genre" maxLength={180} defaultValue={track.genre} /></label>
        <label>Year<input name="year" type="number" min="1" max="9999" defaultValue={track.year ?? ''} /></label>
        <label>Track number<input name="trackNumber" type="number" min="1" max="9999" defaultValue={track.trackNumber} /></label>
        <label>Disc number<input name="discNumber" type="number" min="1" max="9999" defaultValue={track.discNumber} /></label>
      </div>
      {problem && <p className="admin-error" role="alert">{problem}</p>}
      <div className="dialog-actions"><button type="button" className="secondary-button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="solid-button" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></div>
    </form>
  </Modal>
}
