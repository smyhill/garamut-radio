import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { sampleRate } from './audio.mjs'
import { shuffledRotation } from './rotation.mjs'

const period = 2
const maxSegments = 10
const bytesPerFrame = 4 // Signed 16-bit PCM, two channels.
const recentSeconds = 40
const recentCount = 14

export function createStation({ ffmpeg, directory, log, random = Math.random }) {
  const sessions = new Map()
  let active
  let wanted = []
  let wantedKey = null
  let rotationVersion = 0
  let pending = false
  let error = null
  let worker
  let restartTimer
  let closed = false

  function stop(session) {
    session.input.abort()
    if (session.running) session.child.kill('SIGTERM')
    return Promise.all([session.exit, session.feed])
  }

  async function discard(session) {
    clearTimeout(session.retireTimer)
    await stop(session)
    sessions.delete(session.id)
    const names = await readdir(directory)
    await Promise.all(names.filter(name => name.startsWith(session.id + '-')).map(name =>
      rm(join(directory, name), { force: true })
    ))
  }

  function retire(session) {
    if (!session) return
    void stop(session)
    // Keep files already referenced by clients briefly after a generation changes.
    session.retireTimer = setTimeout(() => void discard(session).catch(log.error.bind(log)), 30_000)
    session.retireTimer.unref()
  }

  function historyStart(plays, edgeFrame) {
    const withinWindow = plays.findIndex(play => play.endFrame > edgeFrame - recentSeconds * sampleRate)
    return Math.max(0, Math.min(withinWindow === -1 ? plays.length : withinWindow, plays.length - recentCount))
  }

  async function countFrames(pcm, id) {
    const { size } = await stat(pcm)
    if (!size || size % bytesPerFrame) throw Error('Invalid playback PCM for ' + id)
    return size / bytesPerFrame
  }

  async function feed(session) {
    const { signal } = session.input
    const { stdin } = session.child
    let nextFrame = 0
    let lastPrune = Date.now()
    const rotation = shuffledRotation(session.roster, random)

    function prepare(track) {
      const pending = track.prepare ? track.prepare(signal).then(async input => {
        try { return { ...track, ...input, frames: await countFrames(input.pcm, track.id) } }
        catch (error) { await input.dispose(); throw error }
      }) : Promise.resolve(track)
      // The next input can fail while the current song is still playing.
      void pending.catch(() => {})
      return pending
    }

    let upcoming = prepare(rotation.next().value)
    try {
      while (!signal.aborted) {
        const track = await upcoming
        upcoming = null
        try {
          if (signal.aborted) return
          upcoming = prepare(rotation.next().value)
          const startFrame = nextFrame
          nextFrame += track.frames
          session.plays.push({ trackId: track.id, startFrame, endFrame: nextFrame })
          // Keep disk and memory use bounded by one current track and a single prepared follow-up.
          for await (const chunk of createReadStream(track.pcm, { signal })) {
            if (!stdin.write(chunk)) await once(stdin, 'drain', { signal })
          }
          if (session.plays.length > recentCount && Date.now() - lastPrune >= 4000) {
            const live = await inspect(session)
            if (live) session.plays.splice(0, historyStart(session.plays, live.edgeFrame))
            lastPrune = Date.now()
          }
        } finally {
          await track.dispose?.()
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        log.error(error)
        session.child.kill('SIGTERM')
      }
    } finally {
      if (upcoming) {
        session.input.abort()
        const unused = await upcoming.catch(() => null)
        await unused?.dispose?.()
      }
    }
  }

  function launch(id, roster) {
    const manifest = join(directory, id + '-index.m3u8')
    const child = spawn(ffmpeg, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-re', '-probesize', '32', '-analyzeduration', '0',
      '-f', 's16le', '-ar', String(sampleRate), '-ac', '2', '-i', 'pipe:0',
      '-c:a', 'aac', '-b:a', '160k', '-f', 'hls', '-hls_time', String(period),
      '-hls_list_size', String(maxSegments), '-hls_delete_threshold', '4',
      '-hls_flags', 'temp_file+delete_segments+omit_endlist+program_date_time',
      '-hls_segment_filename', join(directory, id + '-%08d.ts'), manifest,
    ], { stdio: ['pipe', 'ignore', 'pipe'] })
    const session = { id, manifest, roster, origin: null, running: true, child, input: new AbortController(), plays: [] }
    session.exit = new Promise(resolve => child.once('close', () => {
      session.running = false
      session.input.abort()
      resolve()
      if (!closed && session === active && !pending) {
        restartTimer = setTimeout(() => {
          if (active === session && !pending && !closed) setRotation(wanted, true)
        }, 1500)
        restartTimer.unref()
      }
    }))
    child.stderr.on('data', data => log.error(data.toString().trim()))
    child.on('error', problem => log.error(problem))
    child.stdin.on('error', () => session.input.abort())
    child.stdin.once('close', () => session.input.abort())
    sessions.set(id, session)
    session.feed = feed(session).catch(problem => {
      if (!session.input.signal.aborted) {
        log.error(problem)
        child.kill('SIGTERM')
      }
    })
    return session
  }

  async function inspect(session) {
    if (!session?.running) return null
    try {
      const [manifest, info] = await Promise.all([readFile(session.manifest, 'utf8'), stat(session.manifest)])
      if (!session.running || Date.now() - info.mtimeMs > 8000) return null
      const sequence = Number(manifest.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1])
      const segments = [...manifest.matchAll(/#EXTINF:([\d.]+)[^\n]*\n#EXT-X-PROGRAM-DATE-TIME:([^\n]+)\n([^\n]+)/g)]
      if (segments.length < 3) return null
      if (session.origin === null && sequence === 0) session.origin = Date.parse(segments[0][2])
      if (!Number.isFinite(session.origin)) return null
      const last = segments.at(-1)
      const edge = Date.parse(last[2]) + Number(last[1]) * 1000
      return { manifest, origin: session.origin, edge, edgeFrame: (edge - session.origin) * sampleRate / 1000, generation: session.id }
    } catch (problem) {
      if (problem.code !== 'ENOENT') log.error(problem)
      return null
    }
  }

  async function buildRotation(roster, version) {
    if (!roster.length) {
      retire(active)
      active = undefined
      return
    }
    const id = randomUUID().replaceAll('-', '').slice(0, 12)
    let candidate
    try {
      const inputs = []
      for (const track of roster) {
        if (closed || version !== rotationVersion) return
        inputs.push(track.prepare ? track : { ...track, frames: await countFrames(track.pcm, track.id) })
      }
      if (closed || version !== rotationVersion) return
      candidate = launch(id, inputs)
      const deadline = Date.now() + 20_000
      while (!closed && version === rotationVersion && candidate.running && Date.now() < deadline) {
        if (await inspect(candidate)) {
          if (closed || version !== rotationVersion) return
          retire(active)
          active = candidate
          return
        }
        await delay(180)
      }
      if (!closed && version === rotationVersion) throw Error('Encoder did not publish a playable playlist')
    } finally {
      if (candidate && candidate !== active) await discard(candidate)
    }
  }

  async function drain() {
    while (!closed) {
      const version = rotationVersion
      try {
        await buildRotation(wanted, version)
      } catch (problem) {
        if (version === rotationVersion) {
          error = 'The new rotation could not start. Retry to apply your saved choices.'
          log.error(problem)
        }
      }
      if (version === rotationVersion) break
    }
    pending = false
    worker = undefined
  }

  function setRotation(roster, retry = false) {
    const key = roster.map(track => track.id).join(',')
    if (closed || (!retry && key === wantedKey)) return
    clearTimeout(restartTimer)
    wanted = roster
    wantedKey = key
    rotationVersion++
    pending = true
    error = null
    worker ??= drain()
  }

  return {
    setRotation,
    status: () => ({ pending, error, activeIds: active?.running ? active.roster.map(item => item.id) : [] }),
    timeline: () => inspect(active),
    async snapshot() {
      const session = active
      const live = await inspect(session)
      const serverTime = Date.now()
      if (!live) return { status: 'offline', serverTime, plays: [] }
      const aired = session.plays.filter(play => play.startFrame < live.edgeFrame)
      return {
        status: 'live', serverTime, generation: live.generation, edge: live.edge,
        plays: aired.slice(historyStart(aired, live.edgeFrame)).map(play => ({
          trackId: play.trackId,
          start: live.origin + play.startFrame * 1000 / sampleRate,
          end: live.origin + play.endFrame * 1000 / sampleRate,
        })),
      }
    },
    segment(name) {
      const id = name.match(/^([a-f0-9]{12})-\d{8}\.ts$/)?.[1]
      return id && sessions.has(id) ? join(directory, name) : null
    },
    async close() {
      closed = true
      clearTimeout(restartTimer)
      for (const session of sessions.values()) {
        clearTimeout(session.retireTimer)
        void stop(session)
      }
      await worker
      await Promise.all([...sessions.values()].map(stop))
      await rm(directory, { recursive: true, force: true })
    },
  }
}
