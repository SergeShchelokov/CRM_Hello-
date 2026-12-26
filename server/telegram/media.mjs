const images = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'])
const video = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'])
const audio = new Set(['audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/webm', 'audio/flac', 'audio/aac'])

function fileMedia(file, info, mime, name, label) {
  if (!file?.id) return undefined
  const view = mime === 'application/x-tgsticker' ? 'sticker' : images.has(mime) ? 'image' : video.has(mime) ? 'video' : audio.has(mime) ? 'audio' : 'file'
  return { id: file.id, view, mime: view === 'file' ? 'application/octet-stream' : mime,
    width: info?.width, height: info?.height, name: name || label }
}

function plainRichText(item) {
  if (!item) return ''
  if (typeof item === 'string') return item
  return item.texts?.map(plainRichText).join('') ?? item.alternative_text ?? plainRichText(item.text)
}

function describeRichMessage(message) {
  const sections = []
  const photos = []
  function visit(blocks, title = '') {
    for (const block of blocks ?? []) {
      if (block._ === 'pageBlockPhoto') {
        if (!block.has_spoiler && block.photo) {
          const { media } = describeContent({ _: 'messagePhoto', photo: block.photo })
          if (media) photos.push(media)
        }
      } else if (block.blocks) {
        visit(block.blocks, plainRichText(block.header) || title)
      } else {
        const text = plainRichText(block.text)
        if (text) sections.push({ title, text })
      }
    }
  }
  visit(message?.blocks)
  if (message?.is_full === false || !sections.length) {
    sections.push({ title: '', text: 'Полный текст доступен в Telegram.' })
  }
  const text = sections.map(s => s.title ? s.title + '\n' + s.text : s.text).join('\n\n')
  return { text, label: 'Интерактивное сообщение', sections, photos }
}

export function messageText(content) {
  if (content._ === 'messageRichMessage') return describeRichMessage(content.message).text
  return content.text?.text ?? content.caption?.text ?? ''
}

export function describeContent(content) {
  const text = content.text?.text ?? content.caption?.text ?? ''
  let label = ''
  let media
  let preview
  if (content.is_secret) return { text, label: 'Временное медиа · открыть в Telegram' }
  switch (content._) {
    case 'messageRichMessage': return describeRichMessage(content.message)
    case 'messageText': break
    case 'messagePhoto': {
      label = 'Фото'
      const sizes = (content.photo?.sizes ?? []).filter(s => s.photo?.id)
        .sort((a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height))
      const size = sizes.find(s => Math.max(s.width, s.height) >= 640) ?? sizes.at(-1)
      const original = sizes.at(-1)
      media = fileMedia(original?.photo, original, 'image/jpeg', 'photo.jpg', label)
      if (size?.photo.id !== original?.photo.id) preview = fileMedia(size?.photo, size, 'image/jpeg', 'preview.jpg', label)
      break
    }
    case 'messageVideo':
    case 'messageVideoNote':
    case 'messageAnimation':
    case 'messageVoiceNote':
    case 'messageAudio':
    case 'messageDocument': {
      const [key, title, defaultMime, fileKey = key] = {
        messageVideo: ['video', 'Видео', 'video/mp4'],
        messageVideoNote: ['video_note', 'Видеосообщение', 'video/mp4', 'video'],
        messageAnimation: ['animation', 'Анимация', 'video/mp4'],
        messageVoiceNote: ['voice_note', 'Голосовое сообщение', 'audio/ogg', 'voice'],
        messageAudio: ['audio', 'Аудио', 'audio/mpeg'],
        messageDocument: ['document', 'Документ', 'application/octet-stream'],
      }[content._]
      const item = content[key]
      label = title
      media = fileMedia(item?.[fileKey], item, item?.mime_type?.toLowerCase() || defaultMime, item?.file_name, label)
      break
    }
    case 'messageAnimatedEmoji':
    case 'messageSticker': {
      const sticker = content.sticker ?? content.animated_emoji?.sticker
      const emoji = content.emoji ?? sticker?.emoji ?? ''
      label = content._ === 'messageSticker' ? ('Стикер ' + emoji).trim() : emoji
      const format = sticker?.format?._
      const mime = format === 'stickerFormatWebm' ? 'video/webm' : format === 'stickerFormatTgs' ? 'application/x-tgsticker' : 'image/webp'
      media = fileMedia(sticker?.sticker, sticker, mime, format === 'stickerFormatTgs' ? 'sticker.tgs' : '', label)
      const thumb = sticker?.thumbnail
      if (media?.view === 'sticker' && thumb) {
        preview = fileMedia(thumb.file, thumb, thumb.format?._ === 'thumbnailFormatJpeg' ? 'image/jpeg' : 'image/webp', '', label)
      }
      break
    }
    case 'messageContact':
      label = [content.contact.first_name, content.contact.last_name, content.contact.phone_number].filter(Boolean).join(' · ')
      break
    case 'messageLocation': label = [content.location.latitude, content.location.longitude].join(', '); break
    case 'messageVenue': label = [content.venue.title, content.venue.address].filter(Boolean).join(' · '); break
    case 'messagePoll': label = [content.poll.question?.text ?? content.poll.question, ...content.poll.options.map(o => o.text?.text ?? o.text)].join('\n'); break
    case 'messageDice': label = [content.emoji, content.value].join(' '); break
    default: label = 'Открыть сообщение в Telegram'
  }
  return { text, label, media, preview, spoiler: Boolean(content.has_spoiler), captionAbove: Boolean(content.show_caption_above_media) }
}
