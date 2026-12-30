import { libraryError, maxArtworkBytes } from './library.mjs'

const releaseId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const normalize = value => value?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
const quoted = value => '"' + value.replace(/["\\]/g, '\\$&') + '"'
const userAgent = 'GaramutRadio/0.1 (local album artwork review)'
let nextSearch = 0

async function fetchCover(id, fetcher) {
  let url = new URL('https://coverartarchive.org/release/' + id + '/front-500')
  for (let redirects = 0; redirects < 5; redirects++) {
    const host = url.hostname
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !(host === 'coverartarchive.org' || host === 'archive.org' || host.endsWith('.archive.org'))) return null
    const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(7000), headers: { 'User-Agent': userAgent } })
    const location = response.headers.get('location')
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel()
      url = new URL(location, url)
      continue
    }
    if (!response.ok || !response.body || !/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
        Number(response.headers.get('content-length')) > maxArtworkBytes) {
      await response.body?.cancel()
      return null
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > maxArtworkBytes) return null
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, bytes)
  }
  return null
}

export async function findCovers(album, fetcher = fetch) {
  const now = Date.now()
  if (now < nextSearch) throw libraryError(429, 'Wait a moment before searching again.')
  nextSearch = now + 1100
  const query = 'release:' + quoted(album.album) + ' AND artist:' + quoted(album.albumArtist)
  const url = new URL('https://musicbrainz.org/ws/2/release/?' + new URLSearchParams({ query, fmt: 'json', limit: '20' }))
  try {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': userAgent } })
    if (!response.ok) throw Error('Release search unavailable')
    const { releases } = await response.json()
    const matched = (releases ?? []).filter(release => releaseId.test(release.id) && normalize(release.title) === normalize(album.album) &&
      (release['artist-credit'] ?? []).some(credit => [credit.name, credit.artist?.name].some(name => normalize(name) === normalize(album.albumArtist))))
    matched.sort((a, b) => Number(b.date?.slice(0, 4) === String(album.year)) - Number(a.date?.slice(0, 4) === String(album.year)))
    const images = await Promise.all(matched.slice(0, 5).map(async release => {
      const input = await fetchCover(release.id, fetcher).catch(() => null)
      return input && { input, label: ['Cover Art Archive', release.date?.slice(0, 4), release.country, release.disambiguation].filter(Boolean).join(' · ') }
    }))
    return images.filter(Boolean).slice(0, 3)
  } catch {
    throw libraryError(503, 'The online cover search is unavailable. Try again or upload a cover.')
  }
}
