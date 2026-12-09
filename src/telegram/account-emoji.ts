import type { InjectionKey, Ref } from 'vue'
import { emojiId } from './text-links.mjs'
import { workspaceRequest } from './workspace'

export const emojiAccountKey: InjectionKey<Readonly<Ref<string>>> = Symbol('emojiAccount')
export interface AccountEmoji { id: string; alt: string; format: 'webp' | 'webm' | 'tgs'; preview: boolean; needsRepainting?: boolean }

type Lookup = { promise: Promise<AccountEmoji | undefined>; resolve: (value?: AccountEmoji) => void; reject: (error: unknown) => void }
const accounts = new Map<string, { known: Map<string, AccountEmoji>; requests: Map<string, Lookup>; queue: Set<string> }>()
function catalog(account: string) {
  let value = accounts.get(account)
  if (!value) { value = { known: new Map(), requests: new Map(), queue: new Set() }; accounts.set(account, value) }
  return value
}
export function rememberAccountEmojis(account: string, items: AccountEmoji[]) {
  const { known } = catalog(account)
  for (const emoji of items) if (emojiId(emoji.id)) known.set(emoji.id, emoji)
}
// Many inline emoji may mount in one frame. Share a lookup for repeated IDs and batch TDLib requests.
async function flush(account: string) {
  const { known, queue, requests } = catalog(account)
  const ids = Array.from(queue)
  queue.clear()
  for (let start = 0; start < ids.length; start += 200) {
    const batch = ids.slice(start, start + 200)
    try {
      const data = await workspaceRequest<{ emojis: AccountEmoji[] }>('emoji-resolve', { ids: batch }, account)
      rememberAccountEmojis(account, data.emojis)
      for (const id of batch) requests.get(id)?.resolve(known.get(id))
    } catch (error) { for (const id of batch) requests.get(id)?.reject(error) }
    finally { for (const id of batch) requests.delete(id) }
  }
}
export async function resolveAccountEmojis(account: string, ids: string[]): Promise<AccountEmoji[]> {
  if (!account || import.meta.env.MODE === 'demo') return []
  const { known, requests, queue } = catalog(account)
  const items = await Promise.all([...new Set(ids)].filter(emojiId).map(id => {
    if (known.has(id)) return known.get(id)
    let lookup = requests.get(id)
    if (!lookup) {
      let resolve!: Lookup['resolve'], reject!: Lookup['reject']
      const promise = new Promise<AccountEmoji | undefined>((yes,no) => { resolve = yes; reject = no })
      lookup = { promise, resolve, reject }
      requests.set(id, lookup)
      if (!queue.size) queueMicrotask(() => { void flush(account) })
      queue.add(id)
    }
    return lookup.promise
  }))
  return items.filter((item): item is AccountEmoji => !!item)
}
export function emojiMediaUrl(account: string, id: string, variant: 'original' | 'preview') {
  return '/api/telegram-test/emoji-media/' + id + '/' + variant + '?account=' + encodeURIComponent(account)
}
