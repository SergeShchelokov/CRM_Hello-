// Drafts and quick replies already store strings. Only named links need a portable representation.
const namedLink = /\[((?:\\[\\[\]]|[^\\[\]])+)\]\((https?:\/\/(?:\\[()]|[^\\()\s])+)\)/gi

function slashesBefore(text, index) {
  let start = index
  while (start > 0 && text[start - 1] === '\\') start--
  return index - start
}

export function webUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return ''
  try {
    const url = new URL(value)
    return url.hostname && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

function readLinks(source) {
  let text = ''
  let end = 0
  const links = []
  for (const match of source.matchAll(namedLink)) {
    const url = webUrl(match[2].replace(/\\([()])/g, '$1'))
    if (!url) continue
    const slashes = slashesBefore(source, match.index)
    text += source.slice(end, match.index - slashes) + '\\'.repeat(Math.floor(slashes / 2))
    end = match.index + match[0].length
    if (slashes % 2) { text += match[0]; continue }
    const label = match[1].replace(/\\([\\[\]])/g, '$1')
    if (label.trim()) links.push({ offset: text.length, length: label.trimEnd().length, url })
    text += label
  }
  return { text: text + source.slice(end), links }
}

export function pastedUrl(value) {
  const candidate = value.trim()
  if (/^(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,63}(?::\d{1,5})?(?:[/?#]|$)/iu.test(candidate))
    return webUrl('https://' + candidate)
  return webUrl(candidate)
}

export function textParts(text, links = []) {
  const parts = []
  let end = 0
  for (const link of links) {
    const { offset, length } = link
    const url = webUrl(link.url)
    if (!url || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < end || length <= 0 || offset + length > text.length) continue
    if (end < offset) parts.push({ text: text.slice(end, offset) })
    parts.push({ text: text.slice(offset, offset + length), url })
    end = offset + length
  }
  if (end < text.length) parts.push({ text: text.slice(end) })
  return parts
}

function writeLinks(text, links = []) {
  let source = ''
  for (const part of textParts(text, links.filter(link => !link.bare))) {
    if (part.url) {
      source += '\\'.repeat(slashesBefore(source, source.length))
      source += '[' + part.text.replace(/[\\[\]]/g, '\\$&') + '](' + part.url.replace(/[()]/g, '\\$&') + ')'
    } else {
      // Preserve literal Markdown from Telegram when the user edits some other part of a message.
      source += part.text.replace(namedLink, (match, _label, target, offset) =>
        webUrl(target.replace(/\\([()])/g, '$1')) ? '\\'.repeat(slashesBefore(part.text, offset) + 1) + match : match)
    }
  }
  return source
}

export function telegramLinks(formatted) {
  const text = formatted?.text ?? ''
  const links = []
  for (const { type, offset, length } of formatted?.entities ?? []) {
    const bare = type?._ === 'textEntityTypeUrl'
    if (!bare && type?._ !== 'textEntityTypeTextUrl') continue
    const target = bare ? text.slice(offset, offset + length) : type.url
    // Telegram also recognises bare domains without an explicit scheme.
    const url = webUrl(bare && !/^[\w+.-]+:/.test(target) ? 'https://' + target : target)
    if (url && Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
        offset >= 0 && length > 0 && offset + length <= text.length)
      links.push(bare ? { offset, length, url, bare: true } : { offset, length, url })
  }
  return links.sort((a, b) => a.offset - b.offset)
}

export function formatDraft(source) {
  const { text, links, emojis = [] } = readDraft(source)
  const entities = links.map(({ offset, length, url }) => ({
    _: 'textEntity', offset, length, type: { _: 'textEntityTypeTextUrl', url },
  }))
  for (const { offset, length, id } of emojis)
    entities.push({ _: 'textEntity', offset, length, type: { _: 'textEntityTypeCustomEmoji', custom_emoji_id: id } })
  entities.sort((a, b) => a.offset - b.offset || b.length - a.length)
  return { _: 'formattedText', text, entities }
}

export function emojiId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return ''
  const id = String(value ?? '')
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n ? id : ''
}

export function telegramEmojis(formatted) {
  const text = formatted?.text ?? ''
  return (formatted?.entities ?? []).flatMap(({ offset, length, type }) => {
    const id = type?._ === 'textEntityTypeCustomEmoji' && emojiId(type.custom_emoji_id)
    return id && Number.isInteger(offset) && Number.isInteger(length) && length > 0 && length <= 64 &&
      offset >= 0 && offset + length <= text.length ? [{ offset, length, id }] : []
  }).sort((a, b) => a.offset - b.offset)
}

// Links may contain custom emoji. Translate both ends of each link when changing representations.
function replaceEmojiRanges(text, links, changes) {
  let value = '', end = 0
  const emojis = []
  for (const { offset, length, id, replacement } of changes) {
    value += text.slice(end, offset)
    emojis.push({ offset: value.length, length: replacement.length, id })
    value += replacement
    end = offset + length
  }
  const position = index => changes.reduce((n, item) =>
    item.offset + item.length <= index ? n + item.replacement.length - item.length : n, index)
  return { text: value + text.slice(end), emojis, links: links.map(link => {
    const offset = position(link.offset)
    return { ...link, offset, length: position(link.offset + link.length) - offset }
  }) }
}

export function readDraft(source) {
  const draft = readLinks(source)
  const changes = []
  for (const match of draft.text.matchAll(/<tg-emoji emoji-id="([1-9]\d{0,18})">([^<>\r\n]{1,64})<\/tg-emoji>/g)) {
    const id = emojiId(match[1])
    if (id) changes.push({ offset: match.index, length: match[0].length, id, replacement: match[2] })
  }
  return changes.length ? replaceEmojiRanges(draft.text, draft.links, changes) : draft
}

export function writeDraft(text, links = [], emojis = []) {
  if (!emojis.length) return writeLinks(text, links)
  const changes = []
  let end = 0
  for (const { offset, length, id } of emojis) {
    if (!emojiId(id) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < end || length < 1 || length > 64 || offset + length > text.length) continue
    const alt = text.slice(offset, offset + length)
    if (/[<>\r\n]/.test(alt)) continue
    changes.push({ offset, length, id, replacement: '<tg-emoji emoji-id="' + id + '">' + alt + '</tg-emoji>' })
    end = offset + length
  }
  const draft = replaceEmojiRanges(text, links, changes)
  return writeLinks(draft.text, draft.links)
}

export function richParts(text, links = [], emojis = []) {
  let start = 0
  return textParts(text, links).map(part => {
    const pieces = []
    const end = start + part.text.length
    let cursor = start
    for (const { offset, length, id } of emojis) {
      if (offset < cursor || length <= 0 || offset + length > end || !emojiId(id)) continue
      if (cursor < offset) pieces.push({ text: text.slice(cursor, offset) })
      pieces.push({ text: text.slice(offset, offset + length), id })
      cursor = offset + length
    }
    if (cursor < end) pieces.push({ text: text.slice(cursor, end) })
    start = end
    return { url: part.url, pieces }
  })
}
