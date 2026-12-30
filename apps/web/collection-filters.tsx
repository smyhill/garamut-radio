import { Search, X } from 'lucide-react'
import { useState } from 'react'
import { Modal } from './components'
import type { Track } from './types'

const groups = [
  { key: 'artist', label: 'Artist', search: 'Search artists' },
  { key: 'genre', label: 'Genre', search: 'Search genres' },
  { key: 'year', label: 'Year', search: 'Search years' },
] as const

type FilterKey = typeof groups[number]['key']
export type FilterSelection = Record<FilterKey, string[]>
export const emptyFilters: FilterSelection = { artist: [], genre: [], year: [] }

export function readFilters(params: URLSearchParams): FilterSelection {
  const values = (key: FilterKey) => [...new Set(params.getAll(key).filter(Boolean))]
  return { artist: values('artist'), genre: values('genre'), year: values('year') }
}

export function countFilters(filters: FilterSelection) {
  return filters.artist.length + filters.genre.length + filters.year.length
}

export function matchesFilters(track: Track, filters: FilterSelection) {
  return groups.every(({ key }) => !filters[key].length || filters[key].includes(String(track[key])))
}

export function normalizeSearch(text: string) {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase()
}

type Props = {
  tracks: Track[]
  initial: FilterSelection
  matchingCount: (selection: FilterSelection) => number
  apply: (selection: FilterSelection) => void
  close: () => void
}

export function CollectionFilters({ tracks, initial, matchingCount, apply, close }: Props) {
  const [draft, setDraft] = useState(initial)
  const [group, setGroup] = useState(groups.find(({ key }) => initial[key].length) ?? groups[0])
  const [queries, setQueries] = useState({ artist: '', genre: '', year: '' })
  const terms = normalizeSearch(queries[group.key].trim()).split(/\s+/).filter(Boolean)
  const options = [...new Set(tracks.map(track => String(track[group.key] ?? '')).filter(Boolean))]
    .filter(option => terms.every(term => normalizeSearch(option).includes(term)))
    .sort((a, b) => group.key === 'year' ? Number(b) - Number(a) : a.localeCompare(b))
  const count = matchingCount(draft)

  function toggle(key: FilterKey, value: string) {
    setDraft(current => {
      const values = current[key]
      return { ...current, [key]: values.includes(value) ? values.filter(item => item !== value) : [...values, value] }
    })
  }

  return <Modal title="Filter collection" close={close}>
    <div className="filter-tabs" role="group" aria-label="Filter categories">
      {groups.map(item => <button key={item.key} type="button" className="secondary-button"
        aria-pressed={group.key === item.key} onClick={() => setGroup(item)}>
        {item.label}{draft[item.key].length > 0 && <span className="filter-count">{draft[item.key].length}</span>}
      </button>)}
    </div>
    <div className="search filter-search">
      <Search aria-hidden="true" />
      <input type="search" aria-label={group.search} placeholder={group.search} value={queries[group.key]}
        onChange={event => setQueries({ ...queries, [group.key]: event.target.value })} />
      {queries[group.key] && <button type="button" className="icon-button" aria-label={'Clear ' + group.key + ' search'}
        onClick={() => setQueries({ ...queries, [group.key]: '' })}><X /></button>}
    </div>
    <fieldset className="filter-options">
      <legend className="sr-only">{group.label} options</legend>
      {options.map(option => <label className="filter-option" key={option}>
        <input type="checkbox" checked={draft[group.key].includes(option)}
          onChange={() => toggle(group.key, option)} />
        <span>{option}</span>
      </label>)}
      {options.length === 0 && <p className="filter-empty muted" role="status">No options match this search.</p>}
    </fieldset>
    {countFilters(draft) > 0 && <div className="filter-values" role="group" aria-label="Selected filters">
      {groups.flatMap(({ key, label }) => draft[key].map(value => <button key={key + ':' + value} type="button"
        aria-label={'Remove ' + label.toLowerCase() + ' filter ' + value} onClick={() => toggle(key, value)}>
        <span>{value}</span><X aria-hidden="true" />
      </button>))}
    </div>}
    <div className="dialog-actions">
      <button type="button" className="secondary-button" disabled={!countFilters(draft)}
        onClick={() => setDraft(emptyFilters)}>Clear filters</button>
      <button type="button" className="solid-button" onClick={() => apply(draft)}>
        Show {count} {count === 1 ? 'track' : 'tracks'}
      </button>
    </div>
  </Modal>
}
