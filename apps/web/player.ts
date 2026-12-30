import { useCallback, useEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import { readLocal, shuffled, writeLocal, type Station, type Track } from './types'
import type { Queue } from '../shared/listening.mjs'

type Mode = 'idle' | 'radio' | 'collection'
type Status = 'loading' | 'playing' | 'paused' | 'waiting' | 'error'
type Repeat = 'off' | 'all' | 'one'
export type SleepTimer = { until: number } | { albumId: string }
const emptyQueue: Queue = { ids: [], index: 0, position: 0 }
type NativeAudio = HTMLAudioElement & { getStartDate?: () => Date }

function supportsMediaVolume() {
  const probe = document.createElement('audio')
  try {
    probe.volume = 0.5
    return probe.volume === 0.5
  } catch {
    return false
  }
}

function applyVolume(element: HTMLAudioElement, level: number, adjustable: boolean) {
  if (adjustable) element.volume = level
  element.muted = level === 0
}

function prefersNative(element: NativeAudio) {
  const appleBrowser = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent))
  return element.canPlayType('application/vnd.apple.mpegurl') && appleBrowser
}

export function usePlayer(tracks: Track[], station: Station | null, sendCheckpoint?: (queue: Queue, claim: boolean, background?: boolean) => void, privateAccount = false) {
  const audio = useRef<HTMLAudioElement>(null)
  const engine = useRef<Hls | null>(null)
  const library = useRef<typeof Hls | null>(null)
  useEffect(() => {
    // Native HLS devices don't need to download the JavaScript decoder.
    if (audio.current && !prefersNative(audio.current)) {
      void import('hls.js/light').then(module => { library.current = module.default }).catch(() => {})
    }
  }, [])
  const currentMode = useRef<Mode>('idle')
  const serial = useRef(0)
  const retryCount = useRef(0)
  const retryTimer = useRef<number>(0)
  const liveGeneration = useRef<string | undefined>(undefined)
  const [mode, setMode] = useState<Mode>('idle')
  const [status, setStatus] = useState<Status>('paused')
  const [restored, setRestored] = useState(false)
  const restoredRef = useRef(false)
  const [queue, setQueue] = useState<Queue>(() => privateAccount ? emptyQueue : readLocal('queue', emptyQueue))
  const queueRef = useRef(queue)
  const [repeat, setRepeat] = useState<Repeat>('off')
  const [position, setPosition] = useState(0)
  const [sleepTimer, setSleepTimer] = useState<SleepTimer | null>(null)
  const sleepRef = useRef(sleepTimer)
  const sync = useRef(sendCheckpoint)
  sync.current = sendCheckpoint
  const [duration, setDuration] = useState(0)
  const [programTime, setProgramTime] = useState<number | null>(null)
  const programClock = useRef<{ time: number; mediaTime: number } | null>(null)
  const readProgramTime = useCallback(() => {
    const clock = programClock.current
    const element = audio.current
    if (!clock || !element) return null
    return clock.time + (element.currentTime - clock.mediaTime) * 1000
  }, [])
  const [volumeAdjustable] = useState(supportsMediaVolume)
  const [volume, setVolumeState] = useState(() => {
    const saved = Number(readLocal('volume', 0.8))
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 0.8
  })
  const lastAudibleVolume = useRef(volume || 0.8)
  const activeTrack = tracks.find(track => track.id === queue?.ids?.[queue.index])
  const playedAt = mode === 'radio' && programTime !== null ? programTime : (station?.edge ?? 0) - 1
  const currentPlay = station?.plays.find(play => play.start <= playedAt && play.end > playedAt) ??
    station?.plays.at(-1)
  const radioTrack = tracks.find(track => track.id === currentPlay?.trackId)

  function updateQueue(next: Queue, claim = false) {
    queueRef.current = next
    setQueue(next)
    if (!privateAccount) writeLocal('queue', next)
    sync.current?.(next, claim)
  }

  function getQueue() {
    const element = audio.current
    if (currentMode.current === 'collection' && element?.readyState) {
      return { ...queueRef.current, position: element.ended ? 0 : element.currentTime || 0 }
    }
    return queueRef.current
  }

  function savePosition() {
    if (currentMode.current === 'collection') updateQueue(getQueue())
  }

  function resetSource(nextMode: Mode) {
    const element = audio.current!
    const attempt = ++serial.current
    window.clearTimeout(retryTimer.current)
    currentMode.current = nextMode
    setMode(nextMode)
    restoredRef.current = false
    setRestored(false)
    engine.current?.destroy()
    engine.current = null
    element.pause()
    element.removeAttribute('src')
    element.load()
    setPosition(0)
    setDuration(0)
    programClock.current = null
    setProgramTime(null)
    return { element, attempt }
  }

  function playElement(element: HTMLAudioElement, attempt: number, onFailure?: () => void) {
    void element.play().catch(error => {
      if (attempt !== serial.current || error.name === 'AbortError') return
      if (onFailure && error.name !== 'NotAllowedError') onFailure()
      else setStatus('error')
    })
  }

  function stop() {
    savePosition()
    setSleep(null)
    resetSource('idle')
    setStatus('paused')
  }

  function setSleep(timer: SleepTimer | null) {
    sleepRef.current = timer
    setSleepTimer(timer)
  }

  const stopForSleep = useRef(stop)
  stopForSleep.current = stop
  useEffect(() => {
    if (!sleepTimer || !('until' in sleepTimer)) return
    const check = () => {
      if (sleepRef.current === sleepTimer && Date.now() >= sleepTimer.until) stopForSleep.current()
    }
    const timer = window.setTimeout(check, Math.max(0, sleepTimer.until - Date.now()))
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [sleepTimer])

  function reconnect() {
    if (currentMode.current !== 'radio' || retryTimer.current) return
    if (retryCount.current >= 3) {
      setStatus('error')
      return
    }
    const attempt = serial.current
    retryCount.current++
    setStatus('waiting')
    retryTimer.current = window.setTimeout(() => {
      retryTimer.current = 0
      if (attempt === serial.current && currentMode.current === 'radio') tuneIn(true)
    }, retryCount.current * 1100)
  }

  function tuneIn(retry = false) {
    if (!retry) {
      savePosition()
      retryCount.current = 0
      if (sleepRef.current && 'albumId' in sleepRef.current) setSleep(null)
    }
    const { element, attempt } = resetSource('radio')
    retryTimer.current = 0
    liveGeneration.current = station?.generation
    setStatus(retry ? 'waiting' : 'loading')
    const url = '/live/index.m3u8'
    if (prefersNative(element)) {
      element.src = url
      playElement(element, attempt, reconnect)
    } else {
      const attach = (HlsClient: typeof Hls) => {
        if (attempt !== serial.current) return
        if (!HlsClient.isSupported()) {
          if (element.canPlayType('application/vnd.apple.mpegurl')) {
            element.src = url
            playElement(element, attempt, reconnect)
          } else setStatus('error')
          return
        }
        const hls = new HlsClient({
          liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 5,
          maxLiveSyncPlaybackRate: 1.1, maxBufferLength: 14, backBufferLength: 25,
        })
        engine.current = hls
        hls.on(HlsClient.Events.ERROR, (_event, error) => {
          if (attempt === serial.current && error.fatal) reconnect()
        })
        hls.loadSource(url)
        hls.attachMedia(element)
        playElement(element, attempt, reconnect)
      }
      if (library.current) attach(library.current)
      else void import('hls.js/light').then(module => attach(module.default)).catch(() => {
        if (attempt === serial.current) setStatus('error')
      })
    }
  }

  function playQueue(ids: string[], index = 0, seekTo = 0, claim = true) {
    const track = tracks.find(item => item.id === ids[index])
    if (!track) return
    const { element, attempt } = resetSource('collection')
    if (sleepRef.current && 'albumId' in sleepRef.current && track.albumId !== sleepRef.current.albumId) setSleep(null)
    updateQueue({ ids, index, position: seekTo }, claim)
    setDuration(track.duration)
    setStatus('loading')
    element.src = track.audio
    if (seekTo > 0) {
      element.addEventListener('loadedmetadata', () => {
        if (serial.current === attempt) element.currentTime = Math.min(seekTo, element.duration || seekTo)
      }, { once: true })
    }
    playElement(element, attempt)
  }

  function restoreQueue(checkpoint: Queue) {
    if (currentMode.current !== 'idle' && !restoredRef.current) return
    const track = tracks.find(item => item.id === checkpoint.ids[checkpoint.index])
    if (!track) return
    const saved = { ...checkpoint, position: Math.max(0, Math.min(checkpoint.position, track.duration)) }
    restoredRef.current = true
    currentMode.current = 'collection'
    queueRef.current = saved
    setMode('collection')
    setRestored(true)
    setQueue(saved)
    setDuration(track.duration)
    setPosition(saved.position)
    setStatus('paused')
    if (!privateAccount) writeLocal('queue', saved)
  }

  function next(fromEnd = false) {
    const current = queueRef.current
    const upcoming = tracks.find(track => track.id === current.ids[current.index + 1])
    const timer = sleepRef.current
    if (fromEnd && timer && 'albumId' in timer && (repeat === 'one' || upcoming?.albumId !== timer.albumId)) {
      stop()
    } else if (fromEnd && repeat === 'one') playQueue(current.ids, current.index, 0, false)
    else if (current.index + 1 < current.ids.length) playQueue(current.ids, current.index + 1, 0, !fromEnd)
    else if (repeat === 'all' && current.ids.length) playQueue(current.ids, 0, 0, !fromEnd)
    else if (fromEnd) {
      updateQueue({ ...current, position: 0 })
      setStatus('paused')
    }
  }

  function previous() {
    const current = queueRef.current
    if ((audio.current?.currentTime ?? 0) > 4 || current.index === 0) seek(0)
    else playQueue(current.ids, current.index - 1)
  }

  function seek(seconds: number) {
    if (restoredRef.current && activeTrack) {
      const target = Math.max(0, Math.min(seconds, activeTrack.duration))
      const next = { ...queueRef.current, position: target }
      queueRef.current = next
      setQueue(next)
      setPosition(target)
      if (!privateAccount) writeLocal('queue', next)
    } else if (audio.current && currentMode.current === 'collection' && Number.isFinite(audio.current.duration)) {
      audio.current.currentTime = Math.max(0, Math.min(seconds, audio.current.duration))
      setPosition(audio.current.currentTime)
      savePosition()
    }
  }

  function togglePersonal() {
    const element = audio.current!
    if (!activeTrack) return
    if (mode !== 'collection' || status === 'error' || restoredRef.current) playQueue(queue.ids, queue.index, queue.position)
    else if (element.paused) {
      if (element.ended) seek(0)
      updateQueue(getQueue(), true)
      playElement(element, serial.current)
    } else {
      element.pause()
      setStatus('paused')
      savePosition()
    }
  }

  function addToQueue(id: string, playNext = false) {
    const current = getQueue()
    const ids = [...(current.ids ?? [])]
    ids.splice(playNext ? Math.min(ids.length, current.index + 1) : ids.length, 0, id)
    updateQueue({ ...current, ids })
  }

  function editUpcoming(offset: number, action: 'up' | 'down' | 'remove') {
    const current = getQueue()
    if (offset <= current.index || offset >= current.ids.length) return
    const ids = [...current.ids]
    const [item] = ids.splice(offset, 1)
    if (action !== 'remove') {
      const destination = Math.max(current.index + 1, Math.min(ids.length, offset + (action === 'up' ? -1 : 1)))
      ids.splice(destination, 0, item)
    }
    updateQueue({ ...current, ids })
  }

  function shuffleUpcoming() {
    const current = getQueue()
    updateQueue({
      ...current,
      ids: [...current.ids.slice(0, current.index + 1), ...shuffled(current.ids.slice(current.index + 1))],
    })
  }

  function shuffleQueue() {
    const { ids, index, position } = getQueue()
    const current = ids[index]
    if (!current || ids.length < 2) return
    updateQueue({ ids: [current, ...shuffled(ids.filter((_id, offset) => offset !== index))], index: 0, position })
  }

  function setVolume(level: number) {
    if (audio.current) applyVolume(audio.current, level, volumeAdjustable)
    if (level > 0) lastAudibleVolume.current = level
    setVolumeState(level)
    writeLocal('volume', level)
  }

  function toggleMute() {
    setVolume(volume ? 0 : lastAudibleVolume.current)
  }

  useEffect(() => {
    if (audio.current) applyVolume(audio.current, volume, volumeAdjustable)
  }, [volume, volumeAdjustable])

  useEffect(() => {
    if (mode === 'radio' && station?.rotationEmpty) stop()
  }, [mode, station?.rotationEmpty])

  useEffect(() => {
    if (mode !== 'radio' || !station?.generation) return
    if (liveGeneration.current && liveGeneration.current !== station.generation) tuneIn(true)
    liveGeneration.current = station.generation
  // A new server generation invalidates the existing HLS buffer.
  }, [mode, station?.generation])

  useEffect(() => {
    const element = audio.current
    const persist = (background = false) => {
      if (currentMode.current === 'collection' && audio.current?.readyState) {
        const next = getQueue()
        if (!privateAccount) writeLocal('queue', next)
        sync.current?.(next, false, background)
      }
    }
    const hide = () => persist(true)
    const visibility = () => { if (document.hidden) persist(true) }
    const interval = window.setInterval(() => persist(), 2500)
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', visibility)
      window.clearTimeout(retryTimer.current)
      engine.current?.destroy()
      element?.pause()
      element?.removeAttribute('src')
      element?.load()
    }
  }, [])

  function updateTime() {
    const element = audio.current
    if (!element || element.readyState < 1) return
    const timer = sleepRef.current
    if (timer && 'until' in timer && Date.now() >= timer.until) { stop(); return }
    if (currentMode.current === 'collection') {
      setPosition(element.currentTime)
      if (Number.isFinite(element.duration)) setDuration(element.duration)
    } else if (currentMode.current === 'radio') {
      const hlsDate = engine.current?.playingDate?.getTime()
      const nativeDate = (element as NativeAudio).getStartDate?.()?.getTime()
      const mediaTime = element.currentTime
      let time: number | undefined
      if (hlsDate && Number.isFinite(hlsDate)) time = hlsDate
      else if (nativeDate && Number.isFinite(nativeDate)) time = nativeDate + mediaTime * 1000
      else if (station?.edge && (element.seekable.length || element.buffered.length)) {
        const ranges = element.seekable.length ? element.seekable : element.buffered
        const offset = ranges.end(ranges.length - 1) - mediaTime
        time = station.edge - Math.max(0, offset) * 1000
      }
      if (time !== undefined) {
        programClock.current = { time, mediaTime }
        setProgramTime(time)
      }
    }
  }

  return {
    audio, mode, status, queue, restored, restoreQueue, repeat, setRepeat, position, duration, volume, setVolume, volumeAdjustable, toggleMute,
    activeTrack, radioTrack, currentPlay, programTime, readProgramTime, tuneIn, stop, playQueue, next, previous, seek,
    togglePersonal, addToQueue, editUpcoming, shuffleUpcoming, shuffleQueue, sleepTimer, setSleep, getQueue,
    audioEvents: {
      onTimeUpdate: updateTime,
      onLoadedMetadata: updateTime,
      onPlaying: () => {
        if (currentMode.current !== 'idle') {
          setStatus('playing')
          retryCount.current = 0
          window.clearTimeout(retryTimer.current)
          retryTimer.current = 0
          updateTime()
        }
      },
      onWaiting: () => {
        if (currentMode.current !== 'idle' && audio.current?.src) {
          setStatus(value => value === 'playing' ? 'waiting' : value)
        }
      },
      onPause: () => {
        if (currentMode.current === 'collection' && audio.current?.readyState) setStatus('paused')
      },
      onError: () => {
        if (currentMode.current === 'radio') reconnect()
        else if (currentMode.current === 'collection') setStatus('error')
      },
      onEnded: () => {
        if (currentMode.current === 'collection') next(true)
        else if (currentMode.current === 'radio') reconnect()
      },
    },
  }
}
export type Player = ReturnType<typeof usePlayer>
