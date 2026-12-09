import { emojiId, telegramEmojis } from '../../src/telegram/text-links.mjs'

const stickerFormats = { stickerFormatWebp: 'webp', stickerFormatWebm: 'webm', stickerFormatTgs: 'tgs' }
const thumbnailFormats = { thumbnailFormatWebp: 'webp', thumbnailFormatJpeg: 'jpeg', thumbnailFormatPng: 'png' }
const mime = { webp: 'image/webp', jpeg: 'image/jpeg', png: 'image/png', webm: 'video/webm', tgs: 'application/x-tgsticker' }
const customType = { _: 'stickerTypeCustomEmoji' }
const badInput = () => Object.assign(new Error('Проверьте выбранные эмодзи или набор.'), { code: 'TEST_INPUT' })

function asset(file, format, id) {
  if (!file?.id || !format) return
  return { id: file.id, mime: mime[format], name: id + '.' + format, view: format === 'tgs' ? 'sticker' : format === 'webm' ? 'video' : 'image' }
}

function replyEmojiIds(messages) {
  const ids = new Set()
  for (const { content } of messages) {
    if (!content) continue
    for (const entity of telegramEmojis(content.text ?? content.caption)) ids.add(entity.id)
    const sticker = content.animated_emoji?.sticker ?? content.sticker
    const id = emojiId(sticker?.full_type?.custom_emoji_id)
    if (id) ids.add(id)
  }
  return [...ids]
}

// Quick reply load methods return Ok; the actual data arrives through asynchronous updates.
// Keep only identifiers, never shortcut names, message text or their attachments.
function quickReplyEmoji(client) {
  let order
  const first = new Map()
  const complete = new Map()
  const listeners = new Set()
  function update(event) {
    switch (event._) {
      case 'updateQuickReplyShortcut': {
        const s = event.shortcut
        first.set(s.id, { count: s.message_count, ids: replyEmojiIds([s.first_message].filter(Boolean)) })
        break
      }
      case 'updateQuickReplyShortcutMessages':
        complete.set(event.shortcut_id, replyEmojiIds(event.messages))
        break
      case 'updateQuickReplyShortcutDeleted':
        first.delete(event.shortcut_id)
        complete.delete(event.shortcut_id)
        order = order?.filter(id => id !== event.shortcut_id)
        break
      case 'updateQuickReplyShortcuts':
        order = event.shortcut_ids
        break
      default: return
    }
    for (const listener of listeners) listener()
  }
  function waitUntil(predicate) {
    if (predicate()) return Promise.resolve(true)
    return new Promise(resolve => {
      const finish = value => { clearTimeout(timer); listeners.delete(check); resolve(value) }
      const check = () => { if (predicate()) finish(true) }
      const timer = setTimeout(() => finish(false), 1600)
      listeners.add(check)
    })
  }
  const known = id => complete.has(id) || first.get(id)?.count === 1
  async function read() {
    let unavailable = false
    if (!order) {
      try {
        await client.invoke({ _: 'loadQuickReplyShortcuts' })
        unavailable = !await waitUntil(() => order !== undefined)
      } catch { unavailable = true }
    }
    const missing = (order ?? [...first.keys()]).filter(id => !known(id))
    for (let i = 0; i < missing.length; i += 5) {
      const results = await Promise.allSettled(missing.slice(i, i + 5).map(shortcut_id =>
        client.invoke({ _: 'loadQuickReplyShortcutMessages', shortcut_id })))
      if (results.some(r => r.status === 'rejected')) { unavailable = true; break }
    }
    if (!unavailable && missing.length)
      unavailable = !await waitUntil(() => missing.every(id => known(id) || !order?.includes(id)))
    const ids = (order ?? [...first.keys()]).flatMap(id =>
      first.get(id)?.count === 1 ? first.get(id).ids : complete.get(id) ?? first.get(id)?.ids ?? [])
    return { quickReplyIds: [...new Set(ids)], quickRepliesUnavailable: unavailable }
  }
  return { read, update }
}

export function createAccountEmoji(client, assertCurrent = () => {}) {
  const stickers = new Map()
  let installed = new Set()
  const removing = new Map()
  const shortcuts = quickReplyEmoji(client)
  function remember(sticker) {
    if (sticker?.full_type?._ !== 'stickerFullTypeCustomEmoji') return
    const id = emojiId(sticker.full_type.custom_emoji_id)
    const format = stickerFormats[sticker.format?._]
    const original = asset(sticker.sticker, format, id)
    if (!id || !original) return
    const thumb = sticker.thumbnail
    const preview = asset(thumb?.file, thumbnailFormats[thumb?.format?._], id) ?? (format === 'webp' ? original : undefined)
    const item = { id, alt: sticker.emoji || '🙂', format, preview: !!preview }
    if (sticker.full_type.needs_repainting) item.needsRepainting = true
    stickers.set(id, { item, original, preview })
    return item
  }
  async function installedSets() {
    const result = await client.invoke({ _: 'getInstalledStickerSets', sticker_type: customType })
    const sets = result.sets.filter(set => set.sticker_type?._ === customType._ && !set.is_archived)
      .map(set => ({ id: String(set.id), title: set.title, name: set.name, count: set.size }))
    installed = new Set(sets.map(set => set.id))
    return sets
  }
  async function resolve(ids) {
    if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== 'string' || !emojiId(id))) throw badInput()
    const distinct = [...new Set(ids)]
    const missing = distinct.filter(id => !stickers.has(id))
    if (missing.length) {
      const result = await client.invoke({ _: 'getCustomEmojiStickers', custom_emoji_ids: missing })
      for (const sticker of result.stickers) remember(sticker)
    }
    return { emojis: distinct.flatMap(id => stickers.has(id) ? [stickers.get(id).item] : []) }
  }
  async function uninstall(id) {
    // Check the current account's installed emoji list immediately before a write.
    // An absent pack is already uninstalled, including on a retry after a lost response.
    await installedSets()
    if (installed.has(id)) {
      assertCurrent()
      await client.invoke({ _: 'changeStickerSet', set_id: id, is_installed: false, is_archived: false })
      installed.delete(id)
    }
    return { removed: true }
  }
  return {
    update(event) {
      if (event._ === 'updateInstalledStickerSets' && event.sticker_type?._ === customType._)
        installed = new Set(event.sticker_set_ids.map(String))
      else shortcuts.update(event)
    },
    async catalog() {
      const [sets, reply] = await Promise.all([installedSets(), shortcuts.read()])
      return { sets, ...reply }
    },
    async set(id) {
      if (typeof id !== 'string' || !/^-?[1-9]\d{0,18}$/.test(id)) throw badInput()
      if (!installed.has(id)) await installedSets()
      if (!installed.has(id)) throw badInput()
      const set = await client.invoke({ _: 'getStickerSet', set_id: id })
      if (String(set.id) !== id || set.sticker_type?._ !== customType._) throw badInput()
      return { emojis: set.stickers.map(remember).filter(Boolean) }
    },
    resolve,
    async remove({ id, confirmed }) {
      if (confirmed !== 'yes' || typeof id !== 'string' || !/^-?[1-9]\d{0,18}$/.test(id)) throw badInput()
      if (!removing.has(id))
        removing.set(id, uninstall(id).finally(() => removing.delete(id)))
      return removing.get(id)
    },
    async file(id, rendition) {
      if (!emojiId(id) || !['preview','original'].includes(rendition)) return
      if (!stickers.has(id)) await resolve([id])
      return stickers.get(id)?.[rendition]
    },
  }
}
