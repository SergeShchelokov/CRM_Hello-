import { formatDraft, readDraft, richParts } from '../../src/telegram/text-links.mjs'
import { sections } from '../../src/telegram/sections.mjs'

function inline(draft, offset, text) {
  const inside = (ranges = []) => ranges
    .filter(r => r.offset >= offset && r.offset + r.length <= offset + text.length)
    .map(r => ({ ...r, offset: r.offset - offset }))
  const texts = richParts(text, inside(draft.links), inside(draft.emojis)).flatMap(part => {
    const pieces = part.pieces.map(p => p.id
      ? { _: 'richTextCustomEmoji', custom_emoji_id: p.id, alternative_text: p.text }
      : { _: 'richTextPlain', text: p.text })
    return part.url ? [{ _: 'richTextUrl', url: part.url, text: concat(pieces) }] : pieces
  })
  return concat(texts)
}

function concat(texts) {
  return texts.length === 1 ? texts[0] : { _: 'richTexts', texts }
}

export function richContent(source, files) {
  const draft = readDraft(source)
  const photos = files.map(file => ({
    _: 'inputPageBlockPhoto', photo: { _: 'inputPhoto', photo: { _: 'inputFileLocal', path: file.path } },
  }))
  const blocks = photos.length > 1 ? [{ _: 'inputPageBlockSlideshow', blocks: photos }] : photos
  for (const { title, text, offset } of sections(draft.text)) {
    const paragraph = { _: 'inputPageBlockParagraph', text: inline(draft, offset + (title ? title.length + 1 : 0), text) }
    blocks.push(title ? {
      _: 'inputPageBlockDetails', header: inline(draft, offset, title), is_open: false, blocks: [paragraph],
    } : paragraph)
  }
  return { _: 'inputMessageRichMessage', message: { _: 'inputRichMessage', source: { _: 'richMessageSourceBlocks', blocks } } }
}

// Choose before sending. Never retry a failed rich message as a second message.
export function expandableCaption(source) {
  const formatted = formatDraft(source)
  for (const { title, text, offset } of sections(formatted.text)) {
    if (!title) continue
    formatted.entities.push({
      _: 'textEntity', offset, length: title.length + 1 + text.length, type: { _: 'textEntityTypeExpandableBlockQuote' },
    }, { _: 'textEntity', offset, length: title.length, type: { _: 'textEntityTypeBold' } })
  }
  formatted.entities.sort((a, b) => a.offset - b.offset || b.length - a.length)
  return formatted
}
