import type { Track } from './types'

export type AdminTrack = Track & { rotation: boolean; revision: number }
export type AdminAlbum = {
  id: string; album: string; albumArtist: string; year?: number | null; genre?: string; discs: number; trackCount: number; art: string | null
  revision: string; rotationCount: number
  candidates: { id: string; label: string; url: string }[]
}
export type Snapshot = {
  tracks: AdminTrack[]; albums: AdminAlbum[]
  rotation: { pending: boolean; error: string | null; activeIds: string[] }
}

export async function adminRequest<T = Snapshot>(path = '/tracks', init?: RequestInit): Promise<T> {
  const response = await fetch('/api/admin' + path, init)
  const result = await response.json()
  if (!response.ok) throw Error(result.message ?? 'The request failed. Try again.')
  return result
}

export function coverBody(file: File) {
  const body = new FormData()
  body.append('cover', file)
  return body
}

export function albumApi(id: string) {
  return '/albums/' + encodeURIComponent(id)
}
