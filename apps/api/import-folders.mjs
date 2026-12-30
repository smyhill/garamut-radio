export function separateDiscName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  const match = name.match(/^(.+?)(?:\s*\[|\s*\(|\s+[-–]?\s*)(?:cd|disc|disk)\s*[-_. ]?\s*(\d{1,3})(?:\s*of\s*\d{1,3})?\s*[\])]?$/i)
  return match ? { album: match[1].trim(), discNumber: Number(match[2]) || undefined } : { album: name }
}

export function folderHints(relativePath) {
  const parts = typeof relativePath === 'string' && relativePath.length <= 4096 ? relativePath.split('/') : []
  if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/u.test(part))) return null
  const filename = parts.pop()
  const folders = [...parts]
  const discFolder = folders.at(-1)?.match(/^(?:cd|disc|disk)\s*[-_. ]?\s*(\d{1,3})(?:\s*(?:of|\/|-)\s*\d{1,3})?$/i)
  if (discFolder && folders.length > 1) folders.pop()
  const release = separateDiscName(folders.at(-1))
  if (release.discNumber) folders[folders.length - 1] = release.album
  const stem = filename.replace(/\.[^.]+$/, '')
  const paired = stem.match(/^(\d{1,2})[-.](\d{1,3})[ ._–-]+(.+)$/u)
  const numbered = stem.match(/^(\d{1,3})[ ._–-]+(.+)$/u)
  return {
    key: folders.join('/'),
    album: folders.at(-1),
    artist: folders.length >= 3 ? folders.at(-2) : undefined,
    title: paired?.[3] ?? numbered?.[2] ?? stem,
    discNumber: Number(discFolder?.[1]) || release.discNumber || Number(paired?.[1]) || undefined,
    trackNumber: Number(paired?.[2] ?? numbered?.[1]) || undefined,
  }
}
