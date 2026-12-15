export interface TelegramMedia {
  id: number
  view: 'image' | 'audio' | 'video' | 'file' | 'sticker'
  name: string
  width?: number
  height?: number
}

export interface TelegramTestMessage {
  links?: import('./text-links.mjs').TextLink[]
  emojis?: import('./text-links.mjs').InlineEmoji[]
  albumId?: string
  label: string
  media?: TelegramMedia
  preview?: TelegramMedia
  spoiler?: boolean
  captionAbove?: boolean
  pinned?: boolean
  forwarded?: boolean
  replyToId?: number
  replyQuote?: string
  id: number
  date: number
  outgoing: boolean
  kind: 'text' | 'photo' | 'other'
  text: string
  state: 'sending' | 'sent' | 'read' | 'failed'
}

export type MessageAction = 'reply' | 'edit' | 'pin' | 'copy' | 'quick-reply' | 'forward' | 'delete'
export type MessageOptions = {
  reply: boolean; edit: boolean; pin: boolean; copy: boolean; quickReply: boolean; forward: boolean
  deleteSelf: boolean; deleteAll: boolean; readAt?: number
}

export const replyLabels = {
  waiting: 'Ждёт ответа',
  interested: 'Интересно',
  declined: 'Неинтересно',
  review: 'Уточнить',
} as const
export type ReplyCategory = keyof typeof replyLabels
export type ChatStatus = ReplyCategory | 'new'
export type ChatRemovalScope = 'crm' | 'self' | 'all'
export type AttachmentMode = 'grouped' | 'separate'

export class PartialAttachmentError extends Error {
  constructor(message: string, readonly sentAttachmentIndexes: number[]) {
    super(message)
  }
}

export type LocalBatchCopy = ReturnType<typeof import('./text-links.mjs').readDraft> & {
  campaignId: number
  batchStartedAt: number
  label: string
}

export interface TelegramStageFolder {
  slot: string
  id: number | null
  ids?: number[]
  label: string
  status: 'ready' | 'loading' | 'error' | 'missing'
}

export interface TelegramChat {
  followUp?: import('./chat-timing').FollowUp
  isContact?: boolean
  folderIds?: number[]
  batchCopies?: LocalBatchCopy[]
  classification?: { firstId?: number | null; manual: ChatStatus | null; automatic: ChatStatus | null }
  archived: boolean
  pinOrder?: string | null
  pinsRevision?: number
  avatarId: number
  id: string
  recipient: string
  title: string
  username: string
  unreadCount: number
  markedAsUnread?: boolean
  oldAccount?: boolean
  lastReadInbox: number
  profile?: import('../demo').Profile
  messages: TelegramTestMessage[]
}

export type TelegramContact = { id: number; name: string; username: string }
export type TelegramOperatorProfile = { id: number; name: string; avatarId: number; status: { _: string; expires?: number; was_online?: number } }

export function telegramAvatarUrl(account: string | undefined, id: string | number, fileId: number) {
  return '/api/telegram-test/media/' + id + '/avatar/' + fileId + (account ? '?account=' + encodeURIComponent(account) : '')
}

export function telegramMessageFileUrl(account: string | undefined, chatId: string, messageId: number, fileId: number) {
  return '/api/telegram-test/media/' + chatId + '/' + messageId + '/' + fileId + (account ? '?account=' + encodeURIComponent(account) : '')
}

export function telegramInitials(name: string) {
  return name.replace(/^@/, '').trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('ru') || '?'
}

export interface TelegramTestState {
  stageFolders?: TelegramStageFolder[]
  skippedFolderRecipient?: boolean
  self?: TelegramOperatorProfile
  localChatRemoval: boolean
  phase: 'setup' | 'idle' | 'connecting' | 'qr' | 'password' | 'ready' | 'wrong-account' | 'error'
  dialogs: TelegramChat[]
  expectedAccount: string
  account: string
  recipient: string
  qrImage: string
  error: string
  messages: TelegramTestMessage[]
}

type Action = 'connect' | 'password' | 'change-account' | 'send' | 'view' | 'mark-unread' | 'archive' | 'delete-chat' | 'delete-message' | 'edit-message' | 'pin-message' | 'forward-message' | 'chat-status'

export async function telegramTestRequest(action?: Action, body: Record<string, unknown> = {}, account = ''): Promise<TelegramTestState> {
  const response = await fetch('/api/telegram-test' + (action ? '/' + action : '') + (account ? '?account=' + encodeURIComponent(account) : ''), action
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { cache: 'no-store' })
  const result = await response.json()
  if (!response.ok) {
    const message = result.error ?? 'Тест Telegram недоступен.'
    if (Array.isArray(result.sentAttachmentIndexes) && result.sentAttachmentIndexes.length) {
      throw new PartialAttachmentError(message, result.sentAttachmentIndexes)
    }
    throw new Error(message)
  }
  return result
}

export function photoDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Не удалось прочитать фото.'))
    reader.readAsDataURL(file)
  })
}

export async function attachmentPayload(files: File[]) {
  return Promise.all(files.map(async file => ({ name: file.name, data: await photoDataUrl(file) })))
}
