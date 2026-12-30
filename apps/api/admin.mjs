import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import multipart from '@fastify/multipart'
import { audioFormats, libraryError, maxArtworkBytes } from './library.mjs'
import { findCovers } from './cover-lookup.mjs'

const maxAudioBytes = 100 * 1024 * 1024
const localHosts = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i

export function canAdmin(request, enabled) {
  if (!enabled || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip)) return false
  const host = request.headers.host ?? ''
  if (!localHosts.test(host) || request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  return !origin || origin === 'http://' + host
}

export async function registerAdmin(app, { enabled, storageDir, library, station, pilot, sendMedia, lookup = findCovers }) {
  await app.register(multipart)
  const gate = async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (!pilot && !canAdmin(request, enabled)) return reply.code(403).send({ message: 'Admin is available on this Mac through localhost.' })
  }
  const snapshot = () => ({ tracks: library.adminTracks(), albums: library.adminAlbums(), rotation: station.status() })

  function adminRoute(method, url, handler) {
    app.route({ method, url: '/api/admin' + url, config: { access: 'admin' }, onRequest: gate, handler: async (request, reply) => {
      try {
        return await handler(request, reply)
      } catch (error) {
        const status = error.statusCode
        if (status && status >= 400 && status < 500) {
          return reply.code(status).send({
            message: status === 413 ? 'The upload exceeds the file size or form limits.' : error.message,
          })
        }
        request.log.error(error)
        return reply.code(500).send({ message: 'The changes could not be saved. Try again.' })
      }
    } })
  }

  adminRoute('GET', '/tracks', async () => snapshot())

  adminRoute('POST', '/tracks', async (request, reply) => {
    const temporary = await mkdtemp(join(storageDir, '.upload-'))
    try {
      const part = await request.file({ limits: { files: 1, fields: 1, fileSize: maxAudioBytes, fieldSize: 16384 } })
      if (!part || part.fieldname !== 'audio') throw libraryError(400, 'Choose an audio file to upload.')
      const extension = extname(part.filename).slice(1).toLowerCase()
      if (!audioFormats.has(extension)) throw libraryError(415, 'Choose MP3, FLAC, WAV, M4A, AAC, Ogg, Opus or AIFF audio.')
      const source = join(temporary, 'audio')
      await pipeline(part.file, createWriteStream(source, { flags: 'wx', mode: 0o600 }))
      if (part.file.truncated) throw libraryError(413, 'Choose a file smaller than 100 MB.')
      const path = part.fields.relativePath
      const relativePath = path?.type === 'field' && !path.valueTruncated ? path.value : undefined
      const result = await library.importTrack({ filename: part.filename, source, extension, relativePath })
      return reply.code(201).send(relativePath ? result : { ...result, ...snapshot() })
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  })

  adminRoute('PUT', '/tracks/:id', async request => {
    let details
    let cover
    for await (const part of request.parts({ limits: { files: 1, fields: 1, fileSize: maxArtworkBytes, fieldSize: 8000 } })) {
      if (part.type === 'file' && part.fieldname === 'cover') cover = await part.toBuffer()
      else if (part.type === 'field' && part.fieldname === 'details' && !part.valueTruncated) {
        try {
          details = JSON.parse(part.value)
        } catch {
          throw libraryError(400, 'Track details could not be read.')
        }
      } else throw libraryError(400, 'Only track details and an optional cover are accepted.')
    }
    if (!details || !Number.isInteger(details.revision)) throw libraryError(400, 'Track details are missing.')
    await library.edit(request.params.id, details, cover)
    return snapshot()
  })

  adminRoute('PUT', '/tracks/:id/rotation', async request => {
    if (typeof request.body?.enabled !== 'boolean') throw libraryError(400, 'Choose whether to include the track in rotation.')
    await library.setRotation(request.params.id, request.body.enabled)
    station.setRotation(library.roster())
    return snapshot()
  })

  adminRoute('POST', '/rotation/retry', async () => {
    station.setRotation(library.roster(), true)
    return snapshot()
  })

  adminRoute('PATCH', '/albums/:id', async request => {
    const input = request.body
    if (typeof input?.revision !== 'string' ||
        ['album', 'albumArtist'].some(key => Object.hasOwn(input, key) && (typeof input[key] !== 'string' || !input[key].trim())) ||
        (Object.hasOwn(input, 'genre') && typeof input.genre !== 'string')) throw libraryError(400, 'Check the album details and try again.')
    await library.editAlbum(request.params.id, input)
    return snapshot()
  })

  adminRoute('PUT', '/albums/:id/rotation', async request => {
    if (typeof request.body?.enabled !== 'boolean') throw libraryError(400, 'Choose whether to include the album in rotation.')
    if (await library.setAlbumRotation(request.params.id, request.body.enabled)) station.setRotation(library.roster())
    return snapshot()
  })

  async function coverFile(request) {
    const part = await request.file({ limits: { files: 1, fields: 0, fileSize: maxArtworkBytes } })
    if (!part || part.fieldname !== 'cover') throw libraryError(400, 'Choose an album cover.')
    return { input: await part.toBuffer(), filename: part.filename }
  }

  adminRoute('POST', '/albums/:id/candidates', async request => {
    const { input, filename } = await coverFile(request)
    await library.addCandidate(request.params.id, input, 'From folder · ' + filename)
    return { saved: true }
  })

  adminRoute('GET', '/albums/:id/candidates/:candidate', async (request, reply) => {
    const media = library.candidate(request.params.id, request.params.candidate)
    if (!media) throw libraryError(404, 'Cover suggestion not found.')
    return sendMedia(request, reply, media, false)
  })

  adminRoute('POST', '/albums/:id/lookup', async request => {
    const album = library.album(request.params.id)
    if (!album) throw libraryError(404, 'Album not found.')
    const images = await lookup(album)
    for (const { input, label } of images) {
      await library.addCandidate(album.albumId, input, label).catch(error => {
        if (error.statusCode !== 422) throw error
      })
    }
    return snapshot()
  })

  adminRoute('PUT', '/albums/:id/artwork', async request => {
    const choice = request.isMultipart() ? await coverFile(request) : { candidateId: request.body?.candidateId }
    if (!choice.input && typeof choice.candidateId !== 'string') throw libraryError(400, 'Choose a cover to approve.')
    await library.setAlbumArt(request.params.id, choice)
    return snapshot()
  })
}
