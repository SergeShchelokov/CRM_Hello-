import entries from './one-smi.json'

export const smiEmoji = new Map(entries.map(([id, alt]) => [id!, alt!]))
export function emojiAsset(id: string, format: 'webp' | 'webm') {
  return smiEmoji.has(id) ? import.meta.env.BASE_URL + 'emoji/one_smi/' + id + '.' + format : undefined
}
