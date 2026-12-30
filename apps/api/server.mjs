import { createReadStream } from 'node:fs'
import { access, mkdtemp, rm, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import serveStatic from '@fastify/static'
import { createStation } from '../../radio/station.mjs'
import { findEncoder } from '../../radio/audio.mjs'
import { openLibrary } from './library.mjs'
import { canAdmin, registerAdmin } from './admin.mjs'
import { registerAccountListening, registerListeners } from './listeners.mjs'
import { bootstrapOwner, registerPilotAuth } from './pilot-auth.mjs'
import { pilotConfig } from './pilot-config.mjs'
import { openPilotDatabase } from './pilot-db.mjs'
import { openPilotObjects } from './pilot-objects.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fixtureDir = join(root, 'fixtures')

export async function createApp({
  logger = false,
  enabled = process.env.GARAMUT_LAN !== '1',
  localData = process.env.GARAMUT_DATA_DIR ?? join(root, 'data'),
  lookup,
  privatePilot,
} = {}) {
  const app = Fastify({ logger })
  const directory = await mkdtemp(join(tmpdir(), 'garamut-hls-'))
  const storageDir = privatePilot ? join(directory, 'ingest') : enabled ? localData : null
  let pilot
  let db
  let objects
  let library
  let ffmpeg
  try {
    ffmpeg = await findEncoder()
    if (privatePilot) {
      db = await openPilotDatabase(privatePilot.databaseUrl, { exclusive: true, onError: error => app.log.error({ code: error.code }, 'Pilot database connection interrupted') })
      objects = await openPilotObjects(privatePilot)
      await bootstrapOwner(db, privatePilot.ownerEmail, privatePilot.ownerInviteDigest)
      pilot = { ...privatePilot, db, objects }
    }
    library = await openLibrary({
      fixtureDir, storageDir, scratch: directory, ffmpeg, placeholder: join(root, 'public', 'garamut.png'), pilot,
    })
  } catch (error) {
    objects?.close()
    await db?.close()
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  const station = createStation({ ffmpeg, directory, log: app.log })
  station.setRotation(library.roster())
  const boot = randomUUID()
  app.addHook('onClose', async () => {
    try { await station.close() } finally {
      objects?.close()
      await db?.close()
    }
  })
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
  })
  if (pilot) {
    await registerPilotAuth(app, pilot)
    app.setErrorHandler((error, request, reply) => {
      if (error.statusCode >= 400 && error.statusCode < 500) return reply.code(error.statusCode).send({ message: 'The station couldn’t read this request.' })
      request.log.error({ code: error.code, name: error.name }, 'Private pilot request failed')
      return reply.code(502).send({ message: 'The station is temporarily unavailable.' })
    })
    await registerAccountListening(app, pilot.db)
  } else {
    app.get('/api/auth/session', async () => ({ private: false, account: null }))
    await registerListeners(app, { directory: localData, demo: !enabled })
  }
  app.get('/healthz', { config: { access: 'health' } }, async () => {
    if (pilot) await pilot.db.query('SELECT 1')
    return { status: 'ok' }
  })

  async function sendMedia(req, reply, media, cacheable = true) {
    const size = media.key ? await objects.size(media.key) : (await stat(media.path)).size
    reply.type(media.type).header('Accept-Ranges', 'bytes')
    if (cacheable && !pilot) reply.header('Cache-Control', 'private, max-age=3600')
    let start = 0
    let end = size - 1
    const range = req.headers.range
    if (range && req.method === 'GET') {
      const parts = range.match(/^bytes=(\d*)-(\d*)$/)
      if (parts?.[1]) {
        start = Number(parts[1])
        if (parts[2]) end = Math.min(end, Number(parts[2]))
      } else if (parts?.[2]) start = Math.max(0, size - Number(parts[2]))
      else start = size
      if (!Number.isSafeInteger(start) || start > end) return reply.code(416).header('Content-Range', 'bytes */' + size).send()
      reply.code(206).header('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    }
    if (req.method === 'HEAD') return reply.header('Content-Length', size).send()
    const controller = new AbortController()
    reply.raw.once('close', () => controller.abort())
    const body = media.key ? await objects.read(media.key, range ? `bytes=${start}-${end}` : undefined, controller.signal)
      : createReadStream(media.path, { start, end, signal: controller.signal })
    return reply.header('Content-Length', end - start + 1).send(body)
  }
  await registerAdmin(app, { enabled, storageDir, library, station, lookup, pilot, sendMedia })

  app.get('/api/tracks', (_req, reply) => reply.header('Cache-Control', 'no-store').send(library.publicTracks()))
  app.get('/api/waveforms/:id', async (req, reply) => {
    const waveform = await library.waveform(req.params.id)
    if (!waveform) return reply.code(404).send()
    return reply.header('Cache-Control', pilot ? 'private, no-store' : 'private, no-cache').send(waveform)
  })
  app.get('/api/station/now', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return {
      ...await station.snapshot(),
      catalogRevision: boot + ':' + library.revision(),
      adminEnabled: pilot ? req.account.role === 'admin' : canAdmin(req, enabled),
      rotationEmpty: library.roster().length === 0,
    }
  })

  app.get('/live/index.m3u8', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const live = await station.timeline()
    if (!live) return reply.code(503).send({ error: 'The station is preparing the stream' })
    return reply.type('application/vnd.apple.mpegurl').send(live.manifest)
  })
  app.get('/live/:file', async (req, reply) => {
    const file = station.segment(req.params.file)
    const info = file && await stat(file).catch(() => null)
    if (!info?.isFile()) return reply.code(404).send()
    return reply.type('video/mp2t').header('Cache-Control', 'private, no-store')
      .header('Content-Length', info.size).send(createReadStream(file))
  })

  app.route({
    method: ['GET', 'HEAD'],
    url: '/media/:kind/:id',
    handler: async (req, reply) => {
      const { id, kind } = req.params
      const media = library.media(kind, id)
      if (!media) return reply.code(404).send()
      return sendMedia(req, reply, media)
    },
  })

  await app.register(serveStatic, { root: join(root, 'dist'), wildcard: true, index: false })
  for (const url of ['/', '/admin', '/collection', '/albums/:id']) {
    app.get(url, { config: { access: 'public' } }, (_request, reply) => reply.sendFile('index.html', { maxAge: 0 }))
  }
  return app
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await access(join(root, 'dist/index.html'))
  const privatePilot = process.env.GARAMUT_PRIVATE === '1' ? pilotConfig() : undefined
  if (!privatePilot && (process.env.RENDER === 'true' || process.env.GARAMUT_DATABASE_URL)) throw Error('Set GARAMUT_PRIVATE=1 for the private pilot.')
  const app = await createApp({ logger: { level: 'warn' }, privatePilot })
  const port = Number(process.env.PORT ?? '4178')
  try {
    const host = privatePilot ? (privatePilot.loopback ? '127.0.0.1' : '0.0.0.0') : process.env.GARAMUT_LAN === '1' ? '0.0.0.0' : '127.0.0.1'
    const address = await app.listen({ host, port })
    process.stdout.write('Garamut Radio is ready at ' + address + '\n')
  } catch (error) {
    await app.close()
    throw error
  }
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, async () => {
    await app.close()
  })
}
