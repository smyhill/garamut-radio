import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { changeListening, emptyListening } from '../shared/listening.mjs'

const digest = token => createHash('sha256').update(token).digest('hex')
const identifier = /^[a-z0-9-]{1,80}$/i
const secretPattern = /^[\w-]{43}$/u
const cleanIds = (value, size) => Array.isArray(value) && value.length <= size && value.every(id => typeof id === 'string' && identifier.test(id)) ? value : null
const nameOf = value => typeof value === 'string' && value.trim().length <= 80 ? value.trim() : ''

function queueOf(value) {
  const ids = cleanIds(value?.ids, 10_000)
  if (!ids?.length || !Number.isInteger(value.index) || value.index < 0 || value.index >= ids.length ||
      !Number.isFinite(value.position) || value.position < 0 || value.position > 1800) return null
  return { ids, index: value.index, position: Math.floor(value.position * 10) / 10 }
}

function playlistOf(value) {
  const name = nameOf(value?.name)
  const ids = cleanIds(value?.ids ?? [], 1000)
  return name && ids && typeof value?.id === 'string' && identifier.test(value.id) ? { name, ids: [...new Set(ids)], id: value.id } : null
}

function actionOf(input) {
  if (!input || typeof input !== 'object') return null
  const { type, id, trackId } = input
  const validTrack = typeof trackId === 'string' && identifier.test(trackId)
  if (type === 'favorite') return validTrack && typeof input.enabled === 'boolean' ? { type, trackId, enabled: input.enabled } : null
  if (typeof id !== 'string' || !identifier.test(id)) return null
  if (type === 'create') {
    const playlist = playlistOf(input)
    return playlist && { type, ...playlist }
  }
  if (type === 'rename') return nameOf(input.name) ? { type, id, name: nameOf(input.name) } : null
  if (type === 'delete') return { type, id }
  if (type === 'add') {
    const ids = cleanIds(input.ids, 1000)
    return ids?.length ? { type, id, ids } : null
  }
  if (type === 'remove') return validTrack ? { type, id, trackId } : null
  if (type === 'move') return validTrack && [-1, 1].includes(input.direction) ? { type, id, trackId, direction: input.direction } : null
  return null
}

export async function registerAccountListening(app, db) {
  async function update(id, action) {
    return db.transaction(async client => {
      await client.query('INSERT INTO garamut_listening (account_id, state) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, emptyListening])
      const { rows: [current] } = await client.query('SELECT state, writer, stamp FROM garamut_listening WHERE account_id = $1 FOR UPDATE', [id])
      const next = action(current)
      if (next !== current) await client.query('UPDATE garamut_listening SET state = $1, writer = $2, stamp = $3 WHERE account_id = $4',
        [next.state, next.writer, next.stamp, id])
      return next.state
    })
  }

  app.get('/api/listening', async request => {
    const { rows: [row] } = await db.query('SELECT state FROM garamut_listening WHERE account_id = $1', [request.account.id])
    return row?.state ?? emptyListening
  })

  app.patch('/api/listening', async (request, reply) => {
    const action = actionOf(request.body)
    if (!action) return reply.code(400).send({ message: 'This listening change could not be read.' })
    try {
      return await update(request.account.id, current => {
        try { return { ...current, state: changeListening(current.state, action) } }
        catch (error) { throw Object.assign(error, { statusCode: 409 }) }
      })
    } catch (error) {
      if (error.statusCode !== 409) throw error
      return reply.code(409).send({ message: error.message })
    }
  })

  app.put('/api/listening/checkpoint', async (request, reply) => {
    const checkpoint = queueOf(request.body?.queue)
    const { stamp, claim } = request.body ?? {}
    if (!checkpoint || !Number.isSafeInteger(stamp) || typeof claim !== 'boolean') return reply.code(400).send({ message: 'The playback position could not be read.' })
    const { id, session } = request.account
    await update(id, current => {
      const sameDevice = current.writer === session
      if (sameDevice ? stamp <= Number(current.stamp) : !claim) return current
      return { state: { ...current.state, checkpoint }, writer: session, stamp }
    })
    return reply.code(204).send()
  })
}

export async function registerListeners(app, { directory, demo }) {
  const path = join(directory, demo ? 'demo-listeners.json' : 'listeners.json')
  let profiles = {}
  try { profiles = JSON.parse(await readFile(path, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const codes = new Map()
  const attempts = new Map()
  let writes = Promise.resolve()
  function write(action) {
    const result = writes.then(action)
    writes = result.catch(() => {})
    return result
  }

  async function save(next) {
    const temp = path + '.' + randomUUID() + '.tmp'
    await mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      await writeFile(temp, JSON.stringify(next), { mode: 0o600 })
      await rename(temp, path)
      profiles = next
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  }

  function auth(request) {
    const token = request.headers.authorization?.match(/^Bearer ([\w-]+)$/u)?.[1]
    if (!token || !secretPattern.test(token)) return null
    const device = digest(token)
    const profile = Object.values(profiles).find(item => item.devices.includes(device))
    return profile && { device, profile }
  }

  function limited(request, group, max, interval) {
    const now = Date.now()
    for (const [key, limit] of attempts) if (limit.until <= now) attempts.delete(key)
    const key = group + ':' + request.ip
    const limit = attempts.get(key) ?? { count: 0, until: now + interval }
    attempts.set(key, limit)
    return ++limit.count > max
  }

  function route(method, url, handler) {
    app.route({ method, url: '/api/listening' + url, onRequest: async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const { origin, host } = request.headers
      if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== 'http://' + host && origin !== 'https://' + host)) {
        return reply.code(403).send({ message: 'Open Garamut Radio directly to link a device.' })
      }
    }, handler })
  }

  route('POST', '/profile', (request, reply) => write(async () => {
    if (limited(request, 'profile', 15, 60_000) || Object.keys(profiles).length >= 200) return reply.code(429).send({ message: 'Too many profiles. Try again later.' })
    const { favorites, playlists, checkpoint } = request.body ?? {}
    const ids = cleanIds(favorites, 10_000)
    const lists = Array.isArray(playlists) && playlists.length <= 50 ? playlists.map(playlistOf) : null
    if (!ids || !lists || lists.some(item => !item) || new Set(lists.map(item => item.id)).size !== lists.length || (checkpoint && !queueOf(checkpoint))) {
      return reply.code(400).send({ message: 'This device’s listening data could not be read.' })
    }
    const id = randomUUID()
    const token = randomBytes(32).toString('base64url')
    const state = { favorites: [...new Set(ids)], playlists: lists, checkpoint: queueOf(checkpoint) }
    const device = digest(token)
    await save({ ...profiles, [id]: { id, devices: [device], state, writer: device, stamp: 0 } })
    return reply.code(201).send({ token, state })
  }))

  route('POST', '/code', async (request, reply) => {
    const authorized = auth(request)
    if (!authorized) return reply.code(401).send({ message: 'Link this device again.' })
    if (limited(request, 'issue', 20, 60_000)) return reply.code(429).send({ message: 'Too many codes. Wait a minute and try again.' })
    const now = Date.now()
    for (const [key, entry] of codes) if (entry.expiresAt <= now || entry.device === authorized.device) codes.delete(key)
    const code = randomBytes(5).toString('hex').toUpperCase()
    const expiresAt = now + 5 * 60_000
    codes.set(code, { profileId: authorized.profile.id, device: authorized.device, expiresAt })
    return { code, expiresAt }
  })

  route('POST', '/link', (request, reply) => write(async () => {
    if (limited(request, 'link', 30, 60_000)) return reply.code(429).send({ message: 'Too many attempts. Wait a minute and try again.' })
    const key = String(request.body?.code ?? '').replace(/[\s-]/gu, '').toUpperCase()
    const entry = codes.get(key)
    const profile = entry && profiles[entry.profileId]
    if (!entry || entry.expiresAt <= Date.now() || !profile?.devices.includes(entry.device)) return reply.code(404).send({ message: 'That code is invalid or expired. Create a fresh code on the linked device.' })
    if (profile.devices.length >= 20) return reply.code(409).send({ message: 'This profile already has 20 linked devices.' })
    const token = randomBytes(32).toString('base64url')
    await save({ ...profiles, [profile.id]: { ...profile, devices: [...profile.devices, digest(token)] } })
    codes.delete(key)
    return { token, state: profile.state }
  }))

  route('GET', '', async (request, reply) => {
    const authorized = auth(request)
    return authorized?.profile.state ?? reply.code(401).send({ message: 'Link this device again.' })
  })

  route('PATCH', '', (request, reply) => write(async () => {
    const authorized = auth(request)
    if (!authorized) return reply.code(401).send({ message: 'Link this device again.' })
    const action = actionOf(request.body)
    if (!action) return reply.code(400).send({ message: 'This listening change could not be read.' })
    const { profile } = authorized
    let state
    try { state = changeListening(profile.state, action) } catch (error) { return reply.code(409).send({ message: error.message }) }
    if (state !== profile.state) await save({ ...profiles, [profile.id]: { ...profile, state } })
    return state
  }))

  route('PUT', '/checkpoint', (request, reply) => write(async () => {
    const authorized = auth(request)
    if (!authorized) return reply.code(401).send({ message: 'Link this device again.' })
    const position = queueOf(request.body?.queue)
    const { stamp, claim } = request.body ?? {}
    if (!position || !Number.isSafeInteger(stamp) || typeof claim !== 'boolean') return reply.code(400).send({ message: 'The playback position could not be read.' })
    const { profile, device } = authorized
    if (profile.writer === device ? stamp <= profile.stamp : !claim) return reply.code(204).send()
    await save({ ...profiles, [profile.id]: { ...profile, state: { ...profile.state, checkpoint: position }, writer: device, stamp } })
    return reply.code(204).send()
  }))

  route('DELETE', '/device', (request, reply) => write(async () => {
    const authorized = auth(request)
    if (!authorized) return reply.code(204).send()
    const { profile, device } = authorized
    const devices = profile.devices.filter(id => id !== device)
    const next = { ...profiles }
    if (devices.length) next[profile.id] = { ...profile, devices }
    else delete next[profile.id]
    await save(next)
    return reply.code(204).send()
  }))
}
