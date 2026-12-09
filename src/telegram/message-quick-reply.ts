import { templateAttachmentError, type QuickReply } from '../quickReplies'
import { telegramMessageFileUrl, type MessageOptions, type TelegramTestMessage } from './api'
import { writeDraft } from './text-links.mjs'
import { workspaceRequest } from './workspace'

export async function messageQuickReply(messages: TelegramTestMessage[], chatId: string, operator: string | undefined, signal: AbortSignal): Promise<QuickReply> {
  const permissions = await Promise.all(messages.map(message =>
    workspaceRequest<MessageOptions>('message-options', { chatId, messageId: message.id }, operator, signal)))
  if (permissions.some(item => !item.quickReply)) throw new Error('Telegram не разрешает сохранить это сообщение в шаблон.')

  const files: File[] = []
  for (const { id, media } of messages) {
    if (!media) {
      if (messages.length > 1) throw new Error('Одно из вложений альбома недоступно.')
      continue
    }
    const url = telegramMessageFileUrl(operator, chatId, id, media.id)
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error('Не удалось загрузить вложение «' + media.name + '».')
    const blob = await response.blob()
    files.push(new File([blob], media.name, { type: blob.type }))
    const issue = templateAttachmentError(files, true)
    if (issue) throw new Error(issue)
  }
  const text = messages.filter(message => message.text).map(message =>
    writeDraft(message.text, message.links, message.emojis)).join('\n\n')
  return { shortcut: '', text, images: files, attachmentMode: 'grouped' }
}
