export type Queue = { ids: string[]; index: number; position: number }
export type Playlist = { id: string; name: string; ids: string[] }
export type Listening = { favorites: string[]; playlists: Playlist[]; checkpoint: Queue | null }
export type ListeningAction = { type: 'favorite'; trackId: string; enabled: boolean }
  | { type: 'create'; id: string; name: string; ids?: string[] }
  | { type: 'rename'; id: string; name: string }
  | { type: 'delete'; id: string }
  | { type: 'add'; id: string; ids: string[] }
  | { type: 'remove'; id: string; trackId: string }
  | { type: 'move'; id: string; trackId: string; direction: -1 | 1 }

export const emptyListening: Listening
export function changeListening(state: Listening, action: ListeningAction): Listening
