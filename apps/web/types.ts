export type Track = {
  id: string
  title: string
  artist: string
  album: string
  albumId: string
  albumArtist?: string
  year: number | null
  genre: string
  trackNumber: number
  discNumber: number
  duration: number
  audio: string
  art: string
}

export type Play = { trackId: string; start: number; end: number }
export type Station = {
  status: 'live' | 'offline'
  serverTime: number
  generation?: string
  edge?: number
  plays: Play[]
  catalogRevision?: string
  adminEnabled?: boolean
  rotationEmpty?: boolean
}

export function time(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
}

export function readLocal<T>(key: string, fallback: T): T {
  try {
    const value = window.localStorage.getItem('garamut.' + key)
    return value === null ? fallback : JSON.parse(value)
  } catch {
    return fallback
  }
}

export function writeLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem('garamut.' + key, JSON.stringify(value))
  } catch {
    // Playback also works without persistent browser storage.
  }
}

export function shuffled<T>(input: T[]) {
  const result = [...input]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}
