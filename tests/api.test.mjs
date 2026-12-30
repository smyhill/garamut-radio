import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findEncoder, run, sampleRate } from '../radio/audio.mjs'
import { shuffledRotation } from '../radio/rotation.mjs'
import { createStation } from '../radio/station.mjs'
import { createApp } from '../apps/api/server.mjs'
import { findCovers } from '../apps/api/cover-lookup.mjs'
import { folderHints } from '../apps/api/import-folders.mjs'

test('catalog bytes are seekable and the broadcast advances independently of listeners', async t => {
  const app = await createApp({ enabled: false })
  t.after(() => app.close())
  const catalog = (await app.inject('/api/tracks')).json()
  assert.equal(catalog.length, 2)
  assert.deepEqual(catalog.map(item => Math.round(item.duration)), [60, 57])

  const firstWave = (await app.inject('/api/waveforms/' + catalog[0].id)).json()
  const secondWave = (await app.inject('/api/waveforms/' + catalog[1].id)).json()
  assert.equal(firstWave.duration, catalog[0].duration)
  assert.equal(secondWave.duration, catalog[1].duration)
  assert.equal(firstWave.peaks.length, Math.ceil(firstWave.duration * firstWave.peaksPerSecond))
  assert.ok(new Set(firstWave.peaks).size > 30)
  assert.ok(new Set(secondWave.peaks).size > 30)
  assert.ok(firstWave.peaks.every(peak => Number.isInteger(peak) && peak >= 0 && peak <= 255))
  assert.notDeepEqual(firstWave.peaks.slice(0, 200), secondWave.peaks.slice(0, 200))
  assert.equal((await app.inject('/api/waveforms/missing')).statusCode, 404)

  const head = await app.inject({ method: 'HEAD', url: catalog[0].audio })
  assert.equal(head.statusCode, 200)
  assert.equal(head.headers['accept-ranges'], 'bytes')
  assert.equal(head.rawPayload.length, 0)
  const partial = await app.inject({ url: catalog[0].audio, headers: { range: 'bytes=20-119' } })
  assert.equal(partial.statusCode, 206)
  assert.equal(partial.rawPayload.length, 100)
  const suffix = await app.inject({ url: catalog[0].audio, headers: { range: 'bytes=-100' } })
  assert.equal(suffix.statusCode, 206)
  assert.equal(suffix.rawPayload.length, 100)
  const invalid = await app.inject({ url: catalog[0].audio, headers: { range: 'bytes=100-20' } })
  assert.equal(invalid.statusCode, 416)
  assert.match(invalid.headers['content-range'], /^bytes \*\//)
  assert.equal((await app.inject('/media/tracks/unknown')).statusCode, 404)
  assert.equal((await app.inject(catalog[1].art)).headers['content-type'], 'image/jpeg')

  let live
  for (let i = 0; i < 24; i++) {
    live = (await app.inject('/api/station/now')).json()
    if (live.status === 'live') break
    await setTimeout(500)
  }
  assert.equal(live.status, 'live')
  await setTimeout(2500)
  const later = (await app.inject('/api/station/now')).json()
  assert.equal(later.generation, live.generation)
  assert.ok(later.edge > live.edge)
  const one = await app.inject('/live/index.m3u8')
  const two = await app.inject('/live/index.m3u8')
  assert.equal(one.statusCode, 200)
  assert.match(one.body, /#EXT-X-PROGRAM-DATE-TIME/)
  const segment = one.body.match(/^[a-f0-9]+-\d+\.ts$/m)[0]
  assert.ok(two.body.includes(segment))
  const bytes = await app.inject('/live/' + segment)
  assert.equal(bytes.statusCode, 200)
  assert.equal(bytes.rawPayload[0], 0x47)
  assert.equal(bytes.rawPayload.length % 188, 0)
})

test('shuffle plays every track once per pass and handles small rotations', () => {
  const tracks = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  assert.deepEqual([...shuffledRotation([])], [])
  const singleton = shuffledRotation(tracks.slice(0, 1))
  assert.deepEqual(Array.from({ length: 5 }, () => singleton.next().value.id), ['a', 'a', 'a', 'a', 'a'])
  const pair = shuffledRotation(tracks.slice(0, 2), () => 0.5)
  assert.deepEqual(Array.from({ length: 6 }, () => pair.next().value.id), ['a', 'b', 'a', 'b', 'a', 'b'])

  const rotation = shuffledRotation(tracks, () => 0.5)
  let previous = []
  for (let i = 0; i < 100; i++) {
    const pass = Array.from({ length: tracks.length }, () => rotation.next().value.id)
    assert.deepEqual([...pass].sort(), ['a', 'b', 'c', 'd'])
    assert.notEqual(pass[0], previous.at(-1))
    assert.notDeepEqual(pass, previous)
    previous = pass
  }
})

function correlation(expected, recorded, offset) {
  const frames = Math.floor(Math.min(recorded.length / 4, sampleRate) / 8)
  let best = 0
  // Allow for AAC priming and millisecond rounding in the manifest dates.
  for (let lag = -1400; lag <= 1400; lag += 2) {
    let dot = 0
    let aSquared = 0
    let bSquared = 0
    for (let i = 0; i < frames; i++) {
      const a = expected.readInt16LE((offset + lag + i * 8) * 4)
      const b = recorded.readInt16LE(i * 8 * 4)
      dot += a * b
      aSquared += a * a
      bSquared += b * b
    }
    if (aSquared && bSquared) best = Math.max(best, dot / Math.sqrt(aSquared * bSquared))
  }
  return best
}

test('one continuous HLS stream changes order and encodes the scheduled tracks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'garamut-shuffle-test-'))
  const ffmpeg = await findEncoder()
  const errors = []
  const station = createStation({ ffmpeg, directory, log: { error: value => errors.push(value) }, random: () => 0.5 })
  t.after(() => station.close())
  const clips = [
    ['excerpt-a', 'fixtures/river-light.mp3', '6', '3.3'],
    ['excerpt-b', 'fixtures/copper-sky.mp3', '8', '3.6'],
    ['excerpt-c', 'fixtures/river-light.mp3', '43', '3.9'],
  ]
  const roster = await Promise.all(clips.map(async ([id, file, offset, duration]) => {
    const pcm = join(directory, id + '.pcm')
    await run(ffmpeg, ['-v', 'error', '-ss', offset, '-i', file, '-t', duration, '-map', '0:a:0',
      '-ar', String(sampleRate), '-ac', '2', '-f', 's16le', pcm])
    return { id, pcm }
  }))
  station.setRotation(roster)
  let initialGeneration
  let snapshot
  const deadline = Date.now() + 35_000
  do {
    snapshot = await station.snapshot()
    if (snapshot.status === 'live') {
      initialGeneration ??= snapshot.generation
      assert.equal(snapshot.generation, initialGeneration)
    }
    if (snapshot.plays.length >= 7) break
    await setTimeout(180)
  } while (Date.now() < deadline)
  assert.ok(snapshot.plays.length >= 7, 'three excerpts should continue beyond two complete passes')
  const expected = clips.map(clip => clip[0])
  const passOne = snapshot.plays.slice(0, 3).map(play => play.trackId)
  const passTwo = snapshot.plays.slice(3, 6).map(play => play.trackId)
  assert.deepEqual([...passOne].sort(), expected)
  assert.deepEqual([...passTwo].sort(), expected)
  assert.notDeepEqual(passOne, passTwo)
  for (let i = 1; i < snapshot.plays.length; i++) {
    assert.notEqual(snapshot.plays[i].trackId, snapshot.plays[i - 1].trackId)
    assert.equal(snapshot.plays[i].start, snapshot.plays[i - 1].end)
  }

  const [incoming, existing] = await Promise.all([station.timeline(), station.timeline()])
  assert.equal(incoming.generation, existing.generation)
  assert.equal(incoming.manifest, existing.manifest)
  const secondPass = snapshot.plays.slice(3, 6)
  const segments = [...incoming.manifest.matchAll(/#EXT-X-PROGRAM-DATE-TIME:([^\n]+)\n([^\n]+)/g)]
  const matched = new Set()
  for (const [, date, name] of segments) {
    const start = Date.parse(date)
    const play = secondPass.find(play => start > play.start + 90 && start < play.end - 1200)
    if (!play || matched.has(play.trackId)) continue
    const reference = await readFile(roster.find(track => track.id === play.trackId).pcm)
    const decoded = join(directory, 'decoded-' + play.trackId + '.pcm')
    await run(ffmpeg, ['-v', 'error', '-i', station.segment(name), '-ar', String(sampleRate), '-ac', '2', '-f', 's16le', decoded])
    const offset = Math.round((start - play.start) / 1000 * sampleRate)
    assert.ok(correlation(reference, await readFile(decoded), offset) > 0.8, 'broadcast audio should match the scheduled ' + play.trackId)
    matched.add(play.trackId)
  }
  assert.equal(matched.size, 3)
  assert.deepEqual(errors, [])
})

async function multipart(app, method, url, form, headers = {}) {
  const serialized = new Request('http://localhost', { method, body: form })
  return app.inject({
    method, url, payload: Buffer.from(await serialized.arrayBuffer()),
    headers: { 'content-type': serialized.headers.get('content-type'), ...headers },
  })
}

async function waitForRotation(app, predicate) {
  for (let i = 0; i < 50; i++) {
    const result = (await app.inject('/api/admin/tracks')).json()
    if (predicate(result.rotation)) return result
    await setTimeout(220)
  }
  assert.fail('Rotation did not settle')
}

test('local admin imports real audio, edits album info and art, and persists rotation', async t => {
  const localData = await mkdtemp(join(tmpdir(), 'garamut-admin-test-'))
  let app = await createApp({ localData })
  t.after(async () => {
    await app.close()
    await rm(localData, { force: true, recursive: true })
  })
  assert.equal((await app.inject({ url: '/api/admin/tracks', headers: { host: 'example.org' } })).statusCode, 403)
  assert.equal((await app.inject({ url: '/api/admin/tracks', headers: { origin: 'https://example.org' } })).statusCode, 403)
  assert.equal((await app.inject({ url: '/api/admin/tracks', remoteAddress: '192.168.1.25' })).statusCode, 403)

  const testInput = join(localData, 'short.mp3')
  await run(await findEncoder(), [
    '-nostdin', '-v', 'error', '-i', 'fixtures/river-light.mp3', '-i', 'fixtures/river-light.jpg',
    '-map', '0:a:0', '-map', '1:v:0', '-c', 'copy', '-disposition:v:0', 'attached_pic',
    '-t', '8', '-metadata', 'title=Local upload fixture', '-metadata', 'album=Admin test album', testInput,
  ])
  const audio = await readFile(testInput)
  const upload = new FormData()
  upload.set('audio', new File([audio], 'test.mp3', { type: 'audio/mpeg' }))
  const bad = new FormData()
  bad.set('audio', new File(['not audio'], 'invalid.mp3'))
  assert.equal((await multipart(app, 'POST', '/api/admin/tracks', bad)).statusCode, 422)
  const created = await multipart(app, 'POST', '/api/admin/tracks', upload)
  assert.equal(created.statusCode, 201, created.body)
  const { id, tracks } = created.json()
  const track = tracks.find(item => item.id === id)
  assert.equal(track.title, 'Local upload fixture')
  assert.equal(track.album, 'Admin test album')
  assert.equal(track.rotation, false)
  assert.match(track.art, /\?v=/, 'embedded artwork was imported')
  assert.equal((await multipart(app, 'POST', '/api/admin/tracks', upload)).statusCode, 409)
  const embedded = await app.inject(track.art)
  assert.equal(embedded.headers['content-type'], 'image/jpeg')
  const bytes = await app.inject({ url: track.audio, headers: { range: 'bytes=0-99' } })
  assert.equal(bytes.statusCode, 206)

  const edit = new FormData()
  edit.set('details', JSON.stringify({
    ...track, title: 'Edited test track', album: 'Edited test album', year: 1993, genre: 'Jazz', trackNumber: 2, discNumber: 2,
  }))
  edit.set('cover', new File([await readFile('fixtures/copper-sky.jpg')], 'new-cover.jpg', { type: 'image/jpeg' }))
  const edited = await multipart(app, 'PUT', '/api/admin/tracks/' + id, edit)
  assert.equal(edited.statusCode, 200, edited.body)
  const next = edited.json().tracks.find(item => item.id === id)
  assert.equal(next.albumId, track.albumId)
  assert.equal(next.title, 'Edited test track')
  assert.equal(next.year, 1993)
  assert.equal(next.trackNumber, 2)
  assert.equal(next.discNumber, 2)
  assert.notEqual(next.art, track.art)
  assert.notDeepEqual((await app.inject(next.art)).rawPayload, embedded.rawPayload)
  assert.equal((await multipart(app, 'PUT', '/api/admin/tracks/' + id, edit)).statusCode, 409)

  const set = (trackId, enabled) => app.inject({ method: 'PUT', url: '/api/admin/tracks/' + trackId + '/rotation', payload: { enabled } })
  await waitForRotation(app, rotation => !rotation.pending && rotation.activeIds.length === 2)
  const before = (await app.inject('/api/station/now')).json()
  assert.equal((await set(id, true)).statusCode, 200)
  assert.equal((await set('river-light', false)).statusCode, 200)
  assert.equal((await set('copper-sky', false)).statusCode, 200)
  assert.equal((await app.inject('/live/index.m3u8')).statusCode, 200, 'the prior stream stays available while warming')
  await waitForRotation(app, rotation => !rotation.pending && rotation.activeIds.join() === id)
  const live = (await app.inject('/api/station/now')).json()
  assert.notEqual(live.generation, before.generation)
  assert.ok(live.plays.length > 0 && live.plays.every(play => play.trackId === id))
  assert.equal((await set(id, false)).statusCode, 200)
  await waitForRotation(app, rotation => !rotation.pending && rotation.activeIds.length === 0)
  assert.equal((await app.inject('/api/station/now')).json().rotationEmpty, true)
  assert.equal((await app.inject('/live/index.m3u8')).statusCode, 503)
  assert.equal((await set(id, true)).statusCode, 200)
  await app.close()
  app = await createApp({ localData })
  const after = await waitForRotation(app, rotation => !rotation.pending && rotation.activeIds.join() === id)
  const persisted = after.tracks.find(item => item.id === id)
  assert.equal(persisted.title, 'Edited test track')
  assert.equal(persisted.art, next.art)
  assert.equal(persisted.rotation, true)

  const lan = await createApp({ localData, enabled: false })
  try {
    assert.equal((await lan.inject('/api/admin/tracks')).statusCode, 403)
    assert.equal((await lan.inject(next.audio)).statusCode, 404)
    assert.equal((await lan.inject('/api/tracks')).json().length, 2)
  } finally {
    await lan.close()
  }
})

test('online artwork suggestions stay private and pending until an admin approves them', async t => {
  const localData = await mkdtemp(join(tmpdir(), 'garamut-lookup-test-'))
  const artwork = await readFile('fixtures/copper-sky.jpg')
  const release = 'b78d54f0-8fbd-49b1-a9cc-2c947d84402e'
  const hosts = []
  const lookup = album => findCovers(album, async url => {
    hosts.push(url.hostname)
    if (url.hostname === 'musicbrainz.org') {
      assert.match(url.searchParams.get('query'), /Online fixture/)
      return Response.json({ releases: [
        { id: release, title: 'Similar but different', 'artist-credit': [{ name: album.albumArtist }] },
        { id: release, title: album.album, 'artist-credit': [{ name: album.albumArtist }], date: '2026', country: 'US' },
      ] })
    }
    if (url.hostname === 'coverartarchive.org') {
      assert.equal(url.pathname, '/release/' + release + '/front-500')
      return Response.redirect('https://images.archive.org/test.jpg')
    }
    return new Response(artwork, { headers: { 'Content-Type': 'image/jpeg' } })
  })
  const app = await createApp({ localData, lookup })
  t.after(async () => {
    await app.close()
    await rm(localData, { force: true, recursive: true })
  })
  assert.deepEqual(folderHints('Collection/Music Group/Evening Set [Disc 2]/04- Night River.mp3'), {
    key: 'Collection/Music Group/Evening Set', album: 'Evening Set', artist: 'Music Group', title: 'Night River', discNumber: 2, trackNumber: 4,
  })
  const testInput = join(localData, 'bare.mp3')
  await run(await findEncoder(), ['-v', 'error', '-i', 'fixtures/river-light.mp3', '-map', '0:a:0', '-map_metadata', '-1', '-t', '5', '-c:a', 'copy', testInput])
  const form = new FormData()
  form.set('relativePath', 'Archive/Test Ensemble/Online fixture/CD 2/03 Untitled demo.mp3')
  form.set('audio', new File([await readFile(testInput)], '03 Untitled demo.mp3'))
  const response = await multipart(app, 'POST', '/api/admin/tracks', form)
  assert.equal(response.statusCode, 201, response.body)
  const { id, albumId } = response.json()
  const base = '/api/admin/albums/' + albumId
  const lookupResult = await app.inject({ method: 'POST', url: base + '/lookup' })
  assert.equal(lookupResult.statusCode, 200, lookupResult.body)
  assert.deepEqual(hosts, ['musicbrainz.org', 'coverartarchive.org', 'images.archive.org'])
  const album = lookupResult.json().albums.find(item => item.id === albumId)
  assert.equal(album.art, null)
  assert.equal(album.candidates.length, 1)
  const [suggestion] = album.candidates
  assert.equal((await app.inject(suggestion.url)).headers['content-type'], 'image/jpeg')
  assert.equal((await app.inject({ url: suggestion.url, remoteAddress: '192.168.0.7' })).statusCode, 403)
  assert.equal((await app.inject({ method: 'PUT', url: '/api/admin/albums/incorrect/artwork', payload: { candidateId: suggestion.id } })).statusCode, 404)
  const approved = await app.inject({ method: 'PUT', url: base + '/artwork', payload: { candidateId: suggestion.id } })
  assert.equal(approved.statusCode, 200, approved.body)
  const track = approved.json().tracks.find(item => item.id === id)
  assert.equal(track.discNumber, 2)
  assert.equal(track.trackNumber, 3)
  assert.match(track.art, new RegExp(suggestion.id + '$'))
  assert.equal((await app.inject(track.art)).headers['content-type'], 'image/jpeg')
})

test('one-time device links isolate profiles and preserve the latest listening checkpoint across a restart', async t => {
  const localData = await mkdtemp(join(tmpdir(), 'garamut-listener-test-'))
  let app = await createApp({ localData })
  t.after(async () => {
    await app.close()
    await rm(localData, { recursive: true, force: true })
  })
  const call = (method, path = '', payload, token, origin) => app.inject({ method, url: '/api/listening' + path, payload,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(origin ? { origin } : {}) } })
  const initial = { favorites: ['copper-sky'], playlists: [], checkpoint: null }
  assert.equal((await call('GET')).statusCode, 401)
  assert.equal((await call('POST', '/profile', initial, '', 'https://other.example')).statusCode, 403)
  const owner = (await call('POST', '/profile', initial)).json().token
  const unrelated = (await call('POST', '/profile', { ...initial, favorites: [] })).json().token
  const code = (await call('POST', '/code', undefined, owner)).json().code
  const phone = (await call('POST', '/link', { code })).json().token
  assert.equal((await call('POST', '/link', { code })).statusCode, 404)
  assert.equal((await call('PATCH', '', { type: 'create', id: 'evening', name: 'Evening', ids: ['river-light', 'copper-sky'] }, owner)).statusCode, 200)
  assert.equal((await call('PATCH', '', { type: 'favorite', trackId: 'river-light', enabled: true }, phone)).statusCode, 200)
  assert.deepEqual((await call('GET', '', undefined, unrelated)).json(), { favorites: [], playlists: [], checkpoint: null })

  const queue = { ids: ['river-light', 'copper-sky'], index: 0, position: 19.3 }
  assert.equal((await call('PUT', '/checkpoint', { queue, stamp: 100, claim: true }, owner)).statusCode, 204)
  assert.equal((await call('PUT', '/checkpoint', { queue: { ...queue, index: 1, position: 27.2 }, stamp: 200, claim: true }, phone)).statusCode, 204)
  assert.equal((await call('PUT', '/checkpoint', { queue: { ...queue, position: 48 }, stamp: 300, claim: false }, owner)).statusCode, 204)
  assert.equal((await call('PUT', '/checkpoint', { queue: { ...queue, position: 32 }, stamp: 175, claim: false }, phone)).statusCode, 204)
  await app.close()
  app = await createApp({ localData })
  const saved = (await call('GET', '', undefined, owner)).json()
  assert.deepEqual(saved.favorites, ['copper-sky', 'river-light'])
  assert.deepEqual(saved.playlists, [{ id: 'evening', name: 'Evening', ids: ['river-light', 'copper-sky'] }])
  assert.deepEqual(saved.checkpoint, { ...queue, index: 1, position: 27.2 })
  assert.equal((await call('DELETE', '/device', undefined, phone)).statusCode, 204)
  assert.equal((await call('GET', '', undefined, phone)).statusCode, 401)
  assert.equal((await call('GET', '', undefined, owner)).statusCode, 200)
})
