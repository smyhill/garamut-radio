export const emptyListening = { favorites: [], playlists: [], checkpoint: null }

export function changeListening(state, action) {
  if (action.type === 'favorite') {
    const favorites = state.favorites.filter(id => id !== action.trackId)
    return { ...state, favorites: action.enabled ? [...favorites, action.trackId] : favorites }
  }
  if (action.type === 'create') {
    if (state.playlists.some(playlist => playlist.id === action.id)) return state
    if (state.playlists.length >= 50) throw Error('You can save up to 50 playlists.')
    const ids = [...new Set(action.ids ?? [])]
    if (ids.length > 1000) throw Error('A playlist can hold up to 1,000 tracks.')
    return { ...state, playlists: [...state.playlists, { id: action.id, name: action.name, ids }] }
  }
  if (!state.playlists.some(playlist => playlist.id === action.id)) throw Error('This playlist is no longer available.')
  if (action.type === 'delete') return { ...state, playlists: state.playlists.filter(playlist => playlist.id !== action.id) }
  return { ...state, playlists: state.playlists.map(playlist => {
    if (playlist.id !== action.id) return playlist
    if (action.type === 'rename') return { ...playlist, name: action.name }
    if (action.type === 'remove') return { ...playlist, ids: playlist.ids.filter(id => id !== action.trackId) }
    if (action.type === 'add') {
      const ids = [...new Set([...playlist.ids, ...action.ids])]
      if (ids.length > 1000) throw Error('A playlist can hold up to 1,000 tracks.')
      return { ...playlist, ids }
    }
    const start = playlist.ids.indexOf(action.trackId)
    const end = start + action.direction
    if (start < 0 || end < 0 || end >= playlist.ids.length) return playlist
    const ids = [...playlist.ids]
    ;[ids[start], ids[end]] = [ids[end], ids[start]]
    return { ...playlist, ids }
  }) }
}
