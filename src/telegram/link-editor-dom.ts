import { emojiId, richParts, webUrl, type InlineEmoji, type TextLink } from './text-links.mjs'
import { emojiAsset, smiEmoji } from './smi-emoji'

export function linkFragment(text: string, links: TextLink[], emojis: InlineEmoji[] = []) {
  const fragment = document.createDocumentFragment()
  for (const part of richParts(text, links, emojis)) {
    let parent: DocumentFragment | HTMLAnchorElement = fragment
    if (part.url) {
      const a = document.createElement('a')
      a.href = a.title = part.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      fragment.append(a)
      parent = a
    }
    for (const piece of part.pieces) {
      if (!piece.id) { parent.append(piece.text); continue }
      const asset = emojiAsset(piece.id, 'webp')
      const el = document.createElement(asset ? 'img' : 'span')
      el.dataset.customEmojiId = piece.id
      el.dataset.emoji = piece.text
      el.contentEditable = 'false'
      if (el instanceof HTMLImageElement && asset) {
        el.src = asset
        el.alt = piece.text
        el.draggable = false
        el.className = 'inline-custom-emoji'
      } else {
        el.className = 'editor-custom-emoji'
        const fallback = document.createElement('span')
        fallback.className = 'editor-emoji-fallback'
        fallback.textContent = piece.text
        el.append(fallback)
      }
      parent.append(el)
    }
  }
  return fragment
}

// Browsers put Enter in a block and Shift+Enter in a <br>. A final <br> is a caret placeholder.
export function readEditor(root: ParentNode) {
  const links: TextLink[] = []
  const emojis: InlineEmoji[] = []
  let text = ''
  function visit(parent: ParentNode) {
    let first = true
    let previousBlock = false
    for (const node of parent.childNodes) {
      const el = node instanceof Element ? node : undefined
      if (el?.matches('script, style, template, head, iframe, object, noscript')) continue
      if (!el && (node.nodeType !== Node.TEXT_NODE || !node.textContent)) continue
      const block = !!el?.matches('div,p,li,blockquote,pre,h1,h2,h3,h4,h5,h6')
      if (!first && (block || previousBlock)) text += '\n'
      first = false
      previousBlock = block
      if (!el) text += node.textContent ?? ''
      else if (el.tagName === 'BR') { if (el.nextSibling) text += '\n' }
      else {
        const offset = text.length
        const href = el.getAttribute('href') ?? el.getAttribute('src') ?? ''
        const emojiElement = el.matches('img, tg-emoji, custom-emoji, custom-emoji-element, [class*="emoji" i], [data-entity-type*="emoji" i]')
        const documentId = emojiElement ? (el.getAttribute('data-document-id') ?? el.getAttribute('data-doc-id') ?? el.getAttribute('document-id')) : null
        const id = emojiId(el.getAttribute('data-custom-emoji-id') ?? el.getAttribute('emoji-id') ?? documentId ??
          /^(?:tg:\/\/emoji\?id=|custom-emoji:\/\/)([1-9]\d*)/.exec(href)?.[1])
        if (id) {
          const alt = el.getAttribute('data-emoji') || el.getAttribute('alt') || el.getAttribute('aria-label') ||
            el.querySelector('img[alt]')?.getAttribute('alt') || el.textContent || smiEmoji.get(id)
          if (alt && alt.length <= 64 && !/[<>\r\n]/.test(alt)) {
            emojis.push({ offset, length: alt.length, id })
            text += alt
            continue
          }
        }
        if (el.tagName === 'IMG') { text += el.getAttribute('alt') || ''; continue }
        visit(el)
        const url = el.tagName === 'A' && webUrl(el.getAttribute('href'))
        if (url) {
          const length = text.slice(offset).trimEnd().length
          if (length) links.push({ offset, length, url })
        }
      }
    }
  }
  visit(root)
  return { text, links, emojis }
}

// Recognise an address already written after the selected name. Parentheses inside URLs are allowed.
export function followingUrl(tail: string) {
  const opening = /^[ \t]*\((?=https?:\/\/)/i.exec(tail)
  if (!opening) return
  let nested = 0
  for (let i = opening[0].length; i < tail.length && !/\s/.test(tail[i]); i++) {
    if (tail[i] === '(') nested++
    if (tail[i] !== ')') continue
    if (nested) { nested--; continue }
    const url = webUrl(tail.slice(opening[0].length, i))
    if (url) return { url, length: i + 1 }
    return
  }
}
