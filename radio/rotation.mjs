export function* shuffledRotation(tracks, random = Math.random) {
  let previous
  while (tracks.length) {
    const order = [...tracks]
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    if (previous && order.length > 1 && order[0].id === previous.at(-1).id) {
      const next = 1 + Math.floor(random() * (order.length - 1))
      ;[order[0], order[next]] = [order[next], order[0]]
    }
    // Keep the first track in place to preserve the gap at the cycle boundary.
    if (previous && order.length > 2 && order.every((track, i) => track.id === previous[i].id)) {
      ;[order[1], order[2]] = [order[2], order[1]]
    }
    previous = order
    yield* order
  }
}
