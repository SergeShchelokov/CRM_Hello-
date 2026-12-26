// An empty line separates sections. A one-line paragraph always stays visible.
export function sections(text) {
  const result = []
  for (const match of text.matchAll(/[^\n]+(?:\n(?![ \t]*\n)[^\n]+)*/g)) {
    const paragraph = match[0].trimEnd()
    if (!paragraph.trim()) continue
    const pos = paragraph.indexOf('\n')
    result.push({
      offset: match.index,
      title: pos < 0 ? '' : paragraph.slice(0, pos),
      text: paragraph.slice(pos + 1),
    })
  }
  return result
}

export function sectionIssue(text, photoOnly) {
  if (!photoOnly) return 'В интерактивный ответ можно добавить только фотографии PNG или JPEG.'
  const parts = sections(text)
  if (!parts.some(p => p.title.trim())) return 'Напишите заголовок, затем с новой строки текст раздела.'
  if (parts.length > 20) return 'В одном ответе можно создать до 20 разделов.'
  return ''
}
