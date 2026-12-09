export function groupAlbums(messages) {
  const groups = []
  for (const message of messages) {
    const previous = groups.at(-1)
    const last = previous?.at(-1)
    if (message.kind !== 'text' && message.albumId && message.albumId !== '0' &&
        last?.albumId === message.albumId && last.kind !== 'text' && last.outgoing === message.outgoing) {
      previous.push(message)
    } else {
      groups.push([message])
    }
  }
  return groups
}

// Each row fills six tracks. For three photos the leading image can span two rows.
export function albumLayout(count, ratios = []) {
  if (count <= 1) return { rows: 1, cells: [6], tallFirst: false }
  if (count === 2 && ratios.length === 2 && ratios.every(ratio => ratio > 1.7))
    return { rows: 2, cells: [6, 6], tallFirst: false }
  if (count === 3) {
    const tallFirst = ratios[0] < 1
    return { rows: 2, cells: tallFirst ? [4, 2, 2] : [6, 3, 3], tallFirst }
  }
  const cells = []
  let rows = 0
  while (cells.length < count) {
    const remaining = count - cells.length
    const columns = remaining === 2 || remaining === 4 || remaining % 3 === 1 ? 2 : 3
    for (let index = 0; index < columns; index++) cells.push(6 / columns)
    rows++
  }
  return { rows, cells, tallFirst: false }
}
