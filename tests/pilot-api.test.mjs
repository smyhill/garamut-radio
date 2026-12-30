import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { createApp } from '../apps/api/server.mjs'
import { issueInvite } from '../apps/api/pilot-auth.mjs'
import { pilotConfig } from '../apps/api/pilot-config.mjs'
import { openPilotDatabase } from '../apps/api/pilot-db.mjs'
import { openPilotObjects } from '../apps/api/pilot-objects.mjs'
import { findEncoder, run } from '../radio/audio.mjs'
import sharp from 'sharp'

test('private pilot protects media and persists account, catalog, audio and artwork across a restart', {
  skip: process.env.GARAMUT_PILOT_TEST !== '1' && 'Use a disposable local Postgres database and S3 bucket with GARAMUT_PILOT_TEST=1.',
  timeout: 90_000,
}, async t => {
  const config = pilotConfig()
  assert.ok(config.loopback && (config.bucket?.endsWith('-test') || basename(config.mediaDirectory ?? '').endsWith('-test')),
    'Use an isolated pilot test bucket or disk and a localhost site origin.')
  const scratch = await mkdtemp(join(tmpdir(), 'garamut-pilot-test-'))
  let app = await createApp({ privatePilot: config })
  const db = await openPilotDatabase(config.databaseUrl)
  const objects = await openPilotObjects(config)
  t.after(async () => {
    await app.close()
    await db.close()
    objects.close()
    await rm(scratch, { recursive: true, force: true })
  })

  const makeRequest = (url, method = 'GET', session, payload, headers = {}) => app.inject({ url, method, payload, headers: {
    host: config.site.host, origin: config.site.origin, ...(session ? { cookie: session } : {}), ...headers,
  } })
  const postForm = async (url, method, session, form) => {
    const body = new Request(config.site, { method, body: form })
    return makeRequest(url, method, session, Buffer.from(await body.arrayBuffer()), { 'content-type': body.headers.get('content-type') })
  }
  function sessionOf(response) {
    assert.ok([200, 201].includes(response.statusCode), response.body)
    const cookie = response.headers['set-cookie']
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Strict/)
    return cookie.split(';')[0]
  }
  async function live(session) {
    for (let i = 0; i < 45; i++) {
      const state = (await makeRequest('/api/station/now', 'GET', session)).json()
      if (state.status === 'live' && !state.rotationEmpty) return state
      await setTimeout(240)
    }
    assert.fail('Protected radio did not start.')
  }

  assert.deepEqual((await makeRequest('/api/auth/session')).json(), { private: true, account: null })
  const html = (await makeRequest('/')).body
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1]
  assert.ok(script)
  assert.equal((await makeRequest(script)).statusCode, 200)
  assert.equal((await makeRequest('/api/tracks', 'GET', undefined, undefined, { host: 'wrong.example.test' })).statusCode, 421)
  for (const endpoint of ['/api/tracks', '/api/station/now', '/api/waveforms/river-light', '/api/admin/tracks', '/api/listening',
    '/live/index.m3u8', '/live/aaaaaaaaaaaa-00000000.ts', '/media/tracks/river-light', '/media/art/river-light']) {
    assert.equal((await makeRequest(endpoint)).statusCode, 401, endpoint)
    assert.equal((await makeRequest(endpoint, 'HEAD')).statusCode, 401, endpoint + ' HEAD')
  }
  assert.equal((await makeRequest('/api/auth/sign-in', 'POST', null, { email: 'nobody@example.test', password: 'the wrong password' }, { origin: 'https://wrong.example.test' })).statusCode, 403)

  const names = { admin: `${randomUUID()}@admin.example.test`, listener: `${randomUUID()}@listener.example.test` }
  const password = randomUUID()
  const adminInvite = await issueInvite(db, names.admin, 'admin')
  const listenerInvite = await issueInvite(db, names.listener, 'listener')
  const adminSession = sessionOf(await makeRequest('/api/auth/activate', 'POST', null, { invite: adminInvite, password }))
  const listenerSession = sessionOf(await makeRequest('/api/auth/activate', 'POST', null, { invite: listenerInvite, password }))
  assert.equal((await makeRequest('/api/auth/activate', 'POST', null, { invite: listenerInvite, password })).statusCode, 400)
  assert.equal((await makeRequest('/api/auth/sign-in', 'POST', null, { email: names.listener, password: 'incorrect password' })).statusCode, 401)
  assert.equal((await makeRequest('/api/admin/tracks', 'GET', listenerSession)).statusCode, 403)
  assert.equal((await makeRequest('/api/admin/tracks/copper-sky/rotation', 'PUT', listenerSession, { enabled: false })).statusCode, 403)
  assert.equal((await makeRequest('/api/admin/tracks', 'GET', adminSession)).statusCode, 200)
  const inviteRequest = (session, payload) => makeRequest('/api/admin/invitations', 'POST', session, payload)
  async function invitedToken(email, role) {
    const invitation = await inviteRequest(adminSession, { email, role })
    assert.equal(invitation.statusCode, 201, invitation.body)
    const inviteUrl = new URL(invitation.json().url)
    assert.equal(inviteUrl.origin, config.site.origin)
    return new URLSearchParams(inviteUrl.hash.slice(1)).get('invite')
  }
  const guestEmail = `${randomUUID()}@guest.example.test`
  const editorEmail = `${randomUUID()}@editor.example.test`
  assert.equal((await inviteRequest(null, { email: guestEmail, role: 'admin' })).statusCode, 401)
  assert.equal((await inviteRequest(listenerSession, { email: guestEmail, role: 'admin' })).statusCode, 403)
  assert.equal((await inviteRequest(adminSession, { email: guestEmail, role: 'owner' })).statusCode, 400)
  const guestInvite = await invitedToken(guestEmail, 'listener')
  const activatedGuest = await makeRequest('/api/auth/activate', 'POST', null, { invite: guestInvite, password, role: 'admin' })
  assert.equal(activatedGuest.json().account.role, 'listener')
  assert.equal((await makeRequest('/api/admin/tracks', 'GET', sessionOf(activatedGuest))).statusCode, 403)
  assert.equal((await inviteRequest(adminSession, { email: guestEmail, role: 'admin' })).statusCode, 409)
  assert.equal((await makeRequest('/api/auth/activate', 'POST', null, { invite: guestInvite, password })).statusCode, 400)
  const replacedInvite = await invitedToken(editorEmail, 'listener')
  const editorInvite = await invitedToken(editorEmail, 'admin')
  assert.equal((await makeRequest('/api/auth/activate', 'POST', null, { invite: replacedInvite, password })).statusCode, 400)
  const activatedEditor = await makeRequest('/api/auth/activate', 'POST', null, { invite: editorInvite, password })
  assert.equal(activatedEditor.json().account.role, 'admin')
  assert.equal((await makeRequest('/api/admin/tracks', 'GET', sessionOf(activatedEditor))).statusCode, 200)

  const station = await live(listenerSession)
  assert.equal(station.adminEnabled, false)
  const playlist = await makeRequest('/live/index.m3u8', 'GET', listenerSession)
  const segment = '/live/' + playlist.body.match(/^[\da-f]+-\d+\.ts$/m)[0]
  assert.equal((await makeRequest(segment)).statusCode, 401)
  assert.equal((await makeRequest(segment, 'GET', listenerSession)).rawPayload[0], 0x47)
  const bytes = await makeRequest('/media/tracks/river-light', 'GET', listenerSession, undefined, { range: 'bytes=10-59' })
  assert.equal(bytes.statusCode, 206)
  assert.equal(bytes.rawPayload.length, 50)
  assert.match(bytes.headers['cache-control'], /no-store/)
  assert.equal((await makeRequest('/media/tracks/river-light', 'HEAD', listenerSession)).statusCode, 200)
  assert.ok((await makeRequest('/api/waveforms/river-light', 'GET', listenerSession)).json().peaks.length > 10)

  const previousArt = (await makeRequest('/media/art/river-light', 'GET', listenerSession)).rawPayload
  const cover = new FormData()
  const copper = await readFile('fixtures/copper-sky.jpg')
  const normalizedCopper = await sharp(copper).rotate().resize(960, 960, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#38162a' }).jpeg({ quality: 90 }).toBuffer()
  const replacement = previousArt.equals(normalizedCopper) ? await readFile('fixtures/river-light.jpg') : copper
  cover.set('cover', new File([replacement], 'replacement.jpg'))
  const replaced = await postForm('/api/admin/albums/dusk-sessions/artwork', 'PUT', adminSession, cover)
  assert.equal(replaced.statusCode, 200, replaced.body)
  const artUrl = replaced.json().tracks.find(track => track.id === 'river-light').art
  const currentArt = (await makeRequest(artUrl, 'GET', listenerSession)).rawPayload
  assert.notDeepEqual(currentArt, previousArt)

  const clip = join(scratch, 'sample.mp3')
  await run(await findEncoder(), ['-v', 'error', '-i', 'fixtures/river-light.mp3', '-map', '0:a:0', '-t', '9', '-c:a', 'copy', '-metadata', 'title=Pilot durability excerpt ' + randomUUID(), clip])
  const audio = new FormData()
  audio.set('audio', new File([await readFile(clip)], 'sample.mp3'))
  const created = await postForm('/api/admin/tracks', 'POST', adminSession, audio)
  assert.equal(created.statusCode, 201, created.body)
  const { id } = created.json()
  assert.ok(await objects.size('tracks/' + id + '/source.mp3') > 1000)
  assert.ok(await objects.size('tracks/' + id + '/playback.mp3') > 1000)
  assert.equal((await makeRequest('/api/admin/tracks/' + id + '/rotation', 'PUT', adminSession, { enabled: true })).statusCode, 200)
  assert.equal((await makeRequest('/api/listening', 'PATCH', listenerSession, { type: 'favorite', trackId: 'river-light', enabled: true })).statusCode, 200)
  assert.equal((await makeRequest('/api/listening/checkpoint', 'PUT', listenerSession, { queue: { ids: ['river-light'], index: 0, position: 17.5 }, claim: true, stamp: Date.now() })).statusCode, 204)
  assert.deepEqual((await makeRequest('/api/listening', 'GET', adminSession)).json().favorites, [])

  await app.close()
  app = await createApp({ privatePilot: config })
  const resumed = (await makeRequest('/api/auth/session', 'GET', listenerSession)).json()
  assert.equal(resumed.account.email, names.listener)
  const nextStation = await live(listenerSession)
  assert.notEqual(nextStation.generation, station.generation)
  assert.deepEqual((await makeRequest('/api/listening', 'GET', listenerSession)).json().checkpoint, { ids: ['river-light'], index: 0, position: 17.5 })
  assert.deepEqual((await makeRequest(artUrl, 'GET', listenerSession)).rawPayload, currentArt)
  assert.equal((await makeRequest('/media/tracks/' + id, 'GET', listenerSession)).statusCode, 200)
  assert.equal((await makeRequest('/api/admin/tracks', 'GET', adminSession)).json().tracks.find(track => track.id === id).rotation, true)

  const secondDevice = sessionOf(await makeRequest('/api/auth/sign-in', 'POST', null, { email: names.listener, password }))
  assert.deepEqual((await makeRequest('/api/listening', 'GET', secondDevice)).json().favorites, ['river-light'])
  assert.equal((await makeRequest('/api/auth/sign-out', 'POST', listenerSession, {})).statusCode, 204)
  assert.equal((await makeRequest(segment, 'GET', listenerSession)).statusCode, 401)
  assert.equal((await makeRequest('/api/tracks', 'GET', secondDevice)).statusCode, 200)
})
