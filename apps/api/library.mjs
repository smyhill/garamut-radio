import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createReadStream } from 'node:fs'
import { parseFile } from 'music-metadata'
import sharp from 'sharp'
import { decodeAudio, encodePersonalAudio, maxSeconds, readWaveform } from '../../radio/audio.mjs'
import { folderHints, separateDiscName } from './import-folders.mjs'

export const audioFormats = new Map([
  ['mp3', 'mp3'], ['flac', 'flac'], ['wav', 'wav'], ['m4a', 'mov'], ['aac', 'aac'],
  ['ogg', 'ogg'], ['opus', 'ogg'], ['aif', 'aiff'], ['aiff', 'aiff'],
])
export const maxArtworkBytes = 10 * 1024 * 1024

export function libraryError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function identity(artist, album) {
  return JSON.stringify([artist, album].map(value => value.trim().replace(/\s+/gu, ' ').normalize('NFKC').toLowerCase()))
}

function albumRevision(tracks) {
  return createHash('sha256').update(JSON.stringify(tracks.map(({ id, revision }) => [id, revision]))).digest('hex')
}

function common(tracks, field) {
  const value = tracks[0][field]
  return tracks.every(track => track[field] === value) ? value : undefined
}

function text(value) {
  return typeof value === 'string' ? value.trim().normalize('NFC') : ''
}

function integer(value, field, min, max, fallback) {
  if (value === '' || value === null || value === undefined) return fallback
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN
  if (!Number.isInteger(n) || n < min || n > max) throw libraryError(400, field + ' must be between ' + min + ' and ' + max + '.')
  return n
}

function fields(input, artistFallback = '') {
  const title = text(input.title)
  const artist = text(input.artist)
  const album = text(input.album)
  const albumArtist = text(input.albumArtist) || artist || artistFallback
  const genre = text(input.genre)
  if (!title || !artist || !album) throw libraryError(400, 'Title, artist and album are required.')
  if ([title, artist, album, albumArtist, genre].some(value => value.length > 180)) {
    throw libraryError(400, 'Track details can be up to 180 characters each.')
  }
  return {
    title, artist, album, albumArtist, genre,
    year: integer(input.year, 'Year', 1, 9999, null),
    trackNumber: integer(input.trackNumber, 'Track number', 1, 9999, 1),
    discNumber: integer(input.discNumber, 'Disc number', 1, 9999, 1),
  }
}

function inferredFields(tags, fallback, folder) {
  const short = value => text(value).slice(0, 180)
  const validNumber = value => Number.isInteger(value) && value > 0 && value <= 9999 ? value : undefined
  const release = folder ? separateDiscName(tags.album) : { album: tags.album }
  return fields({
    title: short(tags.title) || short(folder?.title) || short(fallback) || 'Untitled',
    artist: short(tags.artist) || short(tags.albumartist) || short(folder?.artist) || 'Unknown artist',
    album: short(release.album) || short(folder?.album) || 'Unknown album',
    albumArtist: short(tags.albumartist) || (tags.compilation ? 'Various Artists' : short(folder?.artist)),
    genre: short(tags.genre?.[0]),
    year: validNumber(tags.year),
    trackNumber: validNumber(tags.track?.no) ?? folder?.trackNumber,
    discNumber: validNumber(tags.disk?.no) ?? release.discNumber ?? folder?.discNumber,
  })
}

async function saveCover(input, target) {
  try {
    const image = sharp(input, { limitInputPixels: 24_000_000, failOn: 'error' })
    const info = await image.metadata()
    if (!['jpeg', 'png', 'webp'].includes(info.format)) throw Error('Unsupported cover type')
    await image.rotate().resize(960, 960, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#38162a' }).jpeg({ quality: 90 }).toFile(target)
  } catch {
    throw libraryError(422, 'Choose a readable JPEG, PNG or WebP cover under 24 megapixels.')
  }
}

export async function openLibrary({ fixtureDir, storageDir, scratch, ffmpeg, placeholder, pilot }) {
  const seeds = JSON.parse(await readFile(join(fixtureDir, 'catalog.json'), 'utf8'))
  const assets = new Map()
  const seedArt = new Map()
  const defaults = { tracks: [], covers: {}, candidates: {} }
  const persisted = pilot && await pilot.db.catalog()
  let catalogVersion = persisted?.version
  const trackObject = (id, file) => 'tracks/' + id + '/' + file
  const artworkObject = id => 'art/' + id + '.jpg'
  for (const seed of seeds) {
    const art = join(fixtureDir, seed.id + '.jpg')
    seedArt.set(seed.albumId, pilot ? { key: artworkObject(seed.id) } : { path: art })
    if (persisted) continue
    const pcm = join(scratch, seed.id + '.pcm')
    const audio = join(fixtureDir, seed.id + '.mp3')
    await decodeAudio(ffmpeg, audio, pcm)
    const waveform = await readWaveform(pcm)
    if (pilot) {
      const waveformFile = join(scratch, seed.id + '.json')
      await writeFile(waveformFile, JSON.stringify(waveform), { mode: 0o600 })
      await pilot.objects.put(trackObject(seed.id, 'playback.mp3'), audio, 'audio/mpeg')
      await pilot.objects.put(trackObject(seed.id, 'waveform.json'), waveformFile, 'application/json')
      await pilot.objects.put(artworkObject(seed.id), art, 'image/jpeg')
      await rm(pcm, { force: true })
      await rm(waveformFile, { force: true })
    } else assets.set(seed.id, { pcm, audio, waveform })
    defaults.tracks.push({
      ...seed, albumArtist: seed.artist, rotation: true, revision: 1, duration: waveform.duration,
    })
  }

  const statePath = storageDir && join(storageDir, 'catalog.json')
  const uploads = storageDir && join(storageDir, 'tracks')
  const artwork = storageDir && join(storageDir, 'art')
  let state = persisted?.state ?? defaults
  if (statePath) {
    await Promise.all([mkdir(uploads, { recursive: true, mode: 0o700 }), mkdir(artwork, { recursive: true, mode: 0o700 })])
    if (pilot) {
      if (!persisted) catalogVersion = await pilot.db.seedCatalog(defaults)
    } else {
      try {
        state = JSON.parse(await readFile(statePath, 'utf8'))
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    state.candidates ??= {}
    for (const track of state.tracks) {
      if (pilot || !track.digest) continue
      const folder = join(uploads, track.id)
      const waveform = JSON.parse(await readFile(join(folder, 'waveform.json'), 'utf8'))
      assets.set(track.id, { pcm: join(folder, 'playback.pcm'), audio: join(folder, 'playback.mp3'), waveform })
    }
  }

  function albumFor(metadata, records, current) {
    const name = identity(metadata.albumArtist, metadata.album)
    const match = records.find(track => identity(track.albumArtist, track.album) === name)
    if (match) return match.albumId
    if (current && !records.some(track => track.id !== current.id && track.albumId === current.albumId)) return current.albumId
    return randomUUID()
  }

  function publicTrack(track) {
    const { digest, rotation, revision, importFolder, inferredAlbumArtist, source, ...item } = track
    const cover = state.covers[track.albumId]
    return {
      ...item,
      audio: '/media/tracks/' + track.id,
      art: '/media/art/' + track.id + (cover ? '?v=' + cover : ''),
    }
  }

  let revision = 1
  let writes = Promise.resolve()
  function queueWrite(action) {
    const next = writes.then(action)
    writes = next.catch(() => {})
    return next
  }

  async function save(next) {
    if (pilot) catalogVersion = await pilot.db.saveCatalog(next, catalogVersion)
    else {
      const temp = join(storageDir, 'catalog-' + randomUUID() + '.tmp')
      try {
        await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
        await rename(temp, statePath)
      } finally {
        await rm(temp, { force: true }).catch(() => {})
      }
    }
    state = next
    revision++
  }

  function coverMedia(id) {
    return { ...(pilot ? { key: artworkObject(id) } : { path: join(artwork, id + '.jpg') }), type: 'image/jpeg' }
  }

  async function storeCover(input, id) {
    const path = join(artwork, id + '.jpg')
    try {
      await saveCover(input, path)
      if (pilot) await pilot.objects.put(artworkObject(id), path, 'image/jpeg')
    } finally {
      if (pilot) await rm(path, { force: true })
    }
  }

  async function prepareRadio(track, signal) {
    const directory = await mkdtemp(join(scratch, 'playout-'))
    const input = join(directory, 'source')
    const pcm = join(directory, 'track.pcm')
    const dispose = () => rm(directory, { recursive: true, force: true })
    try {
      await pilot.objects.download(trackObject(track.id, track.source ?? 'playback.mp3'), input, signal)
      const format = track.source ? audioFormats.get(track.source.slice('source.'.length)) : 'mp3'
      await decodeAudio(ffmpeg, input, pcm, format, signal)
      await rm(input, { force: true })
      return { pcm, dispose }
    } catch (error) {
      await dispose()
      throw error
    }
  }

  let preparing = false
  return {
    publicTracks: () => state.tracks.map(publicTrack),
    adminTracks: () => state.tracks.map(track => ({ ...publicTrack(track), rotation: track.rotation, revision: track.revision })),
    adminAlbums() {
      const albums = new Map()
      for (const track of state.tracks) {
        const { albumId, album, albumArtist, year, discNumber } = track
        if (!albums.has(albumId)) albums.set(albumId, {
          id: albumId, album, albumArtist, year, discs: new Set(), tracks: [],
          art: (state.covers[albumId] || seedArt.has(albumId)) ? publicTrack(track).art : null,
          candidates: (state.candidates[albumId] ?? []).map(({ id, label }) => ({ id, label, url: '/api/admin/albums/' + albumId + '/candidates/' + id })),
        })
        const group = albums.get(albumId)
        group.discs.add(discNumber)
        group.tracks.push(track)
      }
      return [...albums.values()].map(({ tracks, ...group }) => ({
        ...group, discs: group.discs.size, trackCount: tracks.length, rotationCount: tracks.filter(track => track.rotation).length,
        revision: albumRevision(tracks), year: common(tracks, 'year'), genre: common(tracks, 'genre'),
      }))
    },
    album: albumId => state.tracks.find(track => track.albumId === albumId),
    candidate(albumId, id) {
      if (!state.tracks.some(track => track.albumId === albumId) || !state.candidates[albumId]?.some(item => item.id === id)) return null
      return coverMedia(id)
    },
    revision: () => revision,
    roster: () => state.tracks.filter(track => track.rotation).map(track => pilot
      ? { id: track.id, prepare: signal => prepareRadio(track, signal) } : { id: track.id, pcm: assets.get(track.id).pcm }),
    waveform: id => pilot && state.tracks.some(track => track.id === id) ? pilot.objects.json(trackObject(id, 'waveform.json')) : assets.get(id)?.waveform,
    media(kind, id) {
      const track = state.tracks.find(item => item.id === id)
      if (!track) return null
      if (kind === 'tracks') return { ...(pilot ? { key: trackObject(id, 'playback.mp3') } : { path: assets.get(id).audio }), type: 'audio/mpeg' }
      if (kind !== 'art') return null
      const cover = state.covers[track.albumId]
      if (cover) return coverMedia(cover)
      if (seedArt.has(track.albumId)) return { ...seedArt.get(track.albumId), type: 'image/jpeg' }
      return { path: placeholder, type: 'image/png' }
    },
    async importTrack({ filename, source, extension, relativePath }) {
      if (preparing) throw libraryError(409, 'Another track is being prepared. Try this file again in a moment.')
      preparing = true
      const id = randomUUID()
      const stage = join(storageDir, '.import-' + id)
      const destination = join(uploads, id)
      try {
        const hasher = createHash('sha256')
        for await (const chunk of createReadStream(source)) hasher.update(chunk)
        const digest = hasher.digest('hex')
        const folder = folderHints(relativePath)
        const duplicate = state.tracks.find(track => track.digest === digest)
        if (duplicate) {
          if (!folder) throw libraryError(409, 'This audio file is already in the collection.')
          return { id: duplicate.id, albumId: duplicate.albumId, albumFolder: folder.key, duplicate: true }
        }
        await mkdir(stage, { mode: 0o700 })
        const original = join(stage, 'source.' + extension)
        const pcm = join(stage, 'playback.pcm')
        const audio = join(stage, 'playback.mp3')
        await rename(source, original)
        let waveform
        try {
          await decodeAudio(ffmpeg, original, pcm, audioFormats.get(extension))
          waveform = await readWaveform(pcm)
        } catch {
          throw libraryError(422, 'The server could not decode this audio file. Check the format and try again.')
        }
        if (waveform.duration < 0.05 || waveform.duration > maxSeconds) throw libraryError(422, 'Choose a track between 0.05 seconds and 30 minutes long.')
        const tags = await parseFile(original).then(result => result.common, () => ({}))
        const metadata = inferredFields(tags, filename.slice(0, -(extension.length + 1)), folder)
        await encodePersonalAudio(ffmpeg, pcm, audio, extension === 'mp3' ? original : null)
        await writeFile(join(stage, 'waveform.json'), JSON.stringify(waveform))
        let cover
        const embedded = tags.picture?.find(picture => picture.type === 'Cover (front)') ?? tags.picture?.[0]
        if (embedded && embedded.data.byteLength <= maxArtworkBytes) {
          const candidate = join(stage, 'embedded.jpg')
          try {
            await saveCover(Buffer.from(embedded.data), candidate)
            cover = candidate
          } catch {
            // A malformed or unsupported embedded image should not block the audio.
          }
        }

        const albumId = await queueWrite(async () => {
          const importFolder = folder && createHash('sha256').update(folder.key.normalize('NFC')).digest('hex')
          const inferredAlbumArtist = Boolean(folder && !text(tags.albumartist) && !tags.compilation && !folder.artist)
          const sameFolder = importFolder && state.tracks.find(track => track.importFolder === importFolder &&
            identity('', track.album) === identity('', metadata.album) && (inferredAlbumArtist || track.inferredAlbumArtist))
          const albumId = sameFolder?.albumId ?? albumFor(metadata, state.tracks)
          const previous = state.tracks.filter(track => track.albumId === albumId)
          if (inferredAlbumArtist && sameFolder) {
            const trusted = previous.find(track => !track.inferredAlbumArtist)
            metadata.albumArtist = trusted?.albumArtist ?? (previous.some(track => identity(track.artist, '') !== identity(metadata.artist, ''))
              ? 'Various Artists' : sameFolder.albumArtist)
          }
          const sourceObject = 'source.' + extension
          const next = {
            ...state,
            covers: { ...state.covers },
            tracks: [...state.tracks.map(track => sameFolder && track.albumId === albumId && track.inferredAlbumArtist && track.albumArtist !== metadata.albumArtist
              ? { ...track, albumArtist: metadata.albumArtist, revision: track.revision + 1 } : track),
            { id, albumId, ...metadata, duration: waveform.duration, rotation: false, revision: 1, digest, importFolder, inferredAlbumArtist,
              ...(pilot ? { source: sourceObject } : {}) }],
          }
          if (cover && !next.covers[albumId] && !seedArt.has(albumId)) {
            next.covers[albumId] = id
            if (pilot) await pilot.objects.put(artworkObject(id), cover, 'image/jpeg')
            else await rename(cover, join(artwork, id + '.jpg'))
          }
          if (pilot) {
            await pilot.objects.put(trackObject(id, sourceObject), original, 'application/octet-stream')
            await pilot.objects.put(trackObject(id, 'playback.mp3'), audio, 'audio/mpeg')
            await pilot.objects.put(trackObject(id, 'waveform.json'), join(stage, 'waveform.json'), 'application/json')
            await save(next)
            return albumId
          }
          await rename(stage, destination)
          assets.set(id, { pcm: join(destination, 'playback.pcm'), audio: join(destination, 'playback.mp3'), waveform })
          try {
            await save(next)
          } catch (error) {
            assets.delete(id)
            await rm(destination, { recursive: true, force: true })
            if (next.covers[albumId] === id) await rm(join(artwork, id + '.jpg'), { force: true })
            throw error
          }
          return albumId
        })
        return { id, albumId, albumFolder: folder?.key, duplicate: false }
      } finally {
        preparing = false
        await rm(stage, { recursive: true, force: true })
      }
    },
    async edit(id, input, cover) {
      const metadata = fields(input)
      const nextCover = cover ? randomUUID() : null
      if (nextCover) await storeCover(cover, nextCover)
      try {
        await queueWrite(async () => {
          const current = state.tracks.find(track => track.id === id)
          if (!current) throw libraryError(404, 'Track not found.')
          if (input.revision !== current.revision) throw libraryError(409, 'This track was edited in another window. Reopen it to load the latest details.')
          const albumId = albumFor(metadata, state.tracks, current)
          const covers = { ...state.covers }
          if (nextCover) covers[albumId] = nextCover
          else if (!covers[albumId] && !seedArt.has(albumId) && covers[current.albumId]) {
            covers[albumId] = covers[current.albumId]
          }
          await save({
            ...state,
            tracks: state.tracks.map(track => track.id === id ? { ...track, ...metadata, albumId, revision: track.revision + 1, inferredAlbumArtist: false } : track),
            covers,
          })
        })
      } catch (error) {
        if (nextCover) await rm(join(artwork, nextCover + '.jpg'), { force: true })
        throw error
      }
    },
    async addCandidate(albumId, input, label) {
      const digest = createHash('sha256').update(input).digest('hex')
      await queueWrite(async () => {
        if (!state.tracks.some(track => track.albumId === albumId)) throw libraryError(404, 'Album not found.')
        const list = state.candidates[albumId] ?? []
        if (list.some(item => item.digest === digest)) return
        if (list.length >= 12) throw libraryError(409, 'This album already has 12 cover suggestions.')
        const id = randomUUID()
        const path = join(artwork, id + '.jpg')
        try {
          await storeCover(input, id)
          await save({ ...state, candidates: { ...state.candidates, [albumId]: [...list, { id, digest, label: text(label).slice(0, 180) }] } })
        } catch (error) {
          await rm(path, { force: true })
          throw error
        }
      })
    },
    async setAlbumArt(albumId, { input, candidateId }) {
      await queueWrite(async () => {
        if (!state.tracks.some(track => track.albumId === albumId)) throw libraryError(404, 'Album not found.')
        const candidate = state.candidates[albumId]?.find(item => item.id === candidateId)
        if (!input && !candidate) throw libraryError(404, 'Cover suggestion not found for this album.')
        if (!input && state.covers[albumId] === candidate.id) return
        const id = input ? randomUUID() : candidate.id
        const path = join(artwork, id + '.jpg')
        try {
          if (input) await storeCover(input, id)
          await save({ ...state, covers: { ...state.covers, [albumId]: id } })
        } catch (error) {
          if (input) await rm(path, { force: true })
          throw error
        }
      })
    },
    async setRotation(id, enabled) {
      await queueWrite(async () => {
        const track = state.tracks.find(item => item.id === id)
        if (!track) throw libraryError(404, 'Track not found.')
        if (track.rotation === enabled) return
        await save({ ...state, tracks: state.tracks.map(item => item.id === id ? { ...item, rotation: enabled } : item) })
      })
    },
    async editAlbum(albumId, input) {
      await queueWrite(async () => {
        const tracks = state.tracks.filter(track => track.albumId === albumId)
        if (!tracks.length) throw libraryError(404, 'Album not found.')
        if (input.revision !== albumRevision(tracks)) throw libraryError(409, 'This album changed in another window. Reopen the editor to load the latest details.')
        const next = new Map(tracks.map(track => [track.id, fields({
          ...track,
          album: Object.hasOwn(input, 'album') ? input.album : track.album,
          albumArtist: Object.hasOwn(input, 'albumArtist') ? input.albumArtist : track.albumArtist,
          year: Object.hasOwn(input, 'year') ? input.year : track.year,
          genre: Object.hasOwn(input, 'genre') ? input.genre : track.genre,
        })]))
        const names = new Set([...next.values()].map(track => identity(track.albumArtist, track.album)))
        if (state.tracks.some(track => track.albumId !== albumId && names.has(identity(track.albumArtist, track.album)))) {
          throw libraryError(409, 'Another album already uses this title and album artist.')
        }
        await save({ ...state, tracks: state.tracks.map(track => next.has(track.id)
          ? { ...track, ...next.get(track.id), revision: track.revision + 1, inferredAlbumArtist: false } : track) })
      })
    },
    async setAlbumRotation(albumId, enabled) {
      return queueWrite(async () => {
        const tracks = state.tracks.filter(track => track.albumId === albumId)
        if (!tracks.length) throw libraryError(404, 'Album not found.')
        if (tracks.every(track => track.rotation === enabled)) return false
        await save({ ...state, tracks: state.tracks.map(track => track.albumId === albumId ? { ...track, rotation: enabled } : track) })
        return true
      })
    },
  }
}
