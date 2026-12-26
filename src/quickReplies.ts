import { inject, onMounted, provide, shallowRef, type InjectionKey } from 'vue'
import { readDraft } from './telegram/text-links.mjs'
import type { AttachmentMode } from './telegram/api'

export interface QuickReply {
  shortcut: string
  text: string
  images: File[]
  attachmentMode?: AttachmentMode
}

export function templateAttachmentError(files: File[], telegram: boolean) {
  if (files.some(file => !file.size || (!telegram && !file.type.startsWith('image/')))) {
    return telegram ? 'Выберите непустой файл.' : 'Выберите непустое изображение.'
  }
  return telegram && files.length > 10 ? 'Можно выбрать до 10 вложений.' : ''
}

export function attachmentError(files: File[], telegram: boolean) {
  const issue = templateAttachmentError(files, telegram)
  if (issue) return issue
  return telegram && files.reduce((sum, file) => sum + file.size, 0) > 5 * 1024 * 1024
    ? 'Для отправки выберите вложения общим размером до 5 МБ.' : ''
}

const exampleReplies: QuickReply[] = [
  {
    shortcut: 'бриф',
    text: 'Здравствуйте! Могу прислать короткий бриф с форматом, сроками и условиями. Удобно обсудить здесь?',
    images: [],
  },
  {
    shortcut: 'напоминание',
    text: 'Здравствуйте! Возвращаюсь к предложению о сотрудничестве. Подскажите, интересно ли вам обсудить детали?',
    images: [],
  },
]

function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const request = indexedDB.open('telegram-crm-quick-replies', 1)
    request.onupgradeneeded = () => { request.result.createObjectStore('replies') }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      try {
        const tx = db.transaction('replies', mode)
        const operation = run(tx.objectStore('replies'))
        tx.oncomplete = () => { db.close(); resolve(operation.result) }
        tx.onabort = () => { db.close(); reject(tx.error) }
      } catch (error) {
        db.close()
        reject(error)
      }
    }
  })
}

function loadQuickReplies() {
  return transact<QuickReply[] | undefined>('readonly', store => store.get('all'))
}

export async function loadFirstReply() {
  const replies = await loadQuickReplies() ?? []
  const matches = replies.filter(reply => quickReplyName(reply.shortcut).toLowerCase() === 'первое самое')
  if (matches.length !== 1 || attachmentError(matches[0].images, true)) throw new Error('Проверьте быстрый ответ «Первое самое».')
  return matches[0]
}

function saveQuickReplies(replies: QuickReply[]) {
  return transact('readwrite', store => store.put(replies, 'all'))
}

export function quickReplyName(text: string) {
  return text.trim().normalize('NFC').replace(/\s+/gu, ' ')
}

export function quickReplyCommand(text: string, replies: QuickReply[]) {
  const draft = text.trim()
  if (draft === '/') return ''
  if (!draft.startsWith('/') || /^\/\s/u.test(draft) || /[\r\n\u2028\u2029]/u.test(draft)) return
  const typed = draft.slice(1)
  const query = quickReplyName(readDraft(typed).text).toLowerCase()
  if (query && replies.some(reply => reply.shortcut.toLowerCase().startsWith(query))) return query
  // A single command word can be typed before a matching template exists.
  if (/^[\p{L}\p{N}_-]+$/u.test(typed.normalize('NFC'))) return query
}

const quickRepliesKey: InjectionKey<ReturnType<typeof provideQuickReplies>> = Symbol('quick replies')

export function provideQuickReplies() {
  const replies = shallowRef(exampleReplies)
  const ready = shallowRef(false)
  const saving = shallowRef(false)
  const error = shallowRef('')

  onMounted(async () => {
    try {
      replies.value = await loadQuickReplies() ?? exampleReplies
      ready.value = true
    } catch {
      error.value = 'Не удалось загрузить сохранённые ответы.'
    }
  })

  async function update(next: QuickReply[]) {
    if (!ready.value || saving.value) return false
    saving.value = true
    error.value = ''
    try {
      await saveQuickReplies(next)
      replies.value = next
      return true
    } catch {
      error.value = 'Не удалось сохранить ответы в этом браузере.'
      return false
    } finally {
      saving.value = false
    }
  }

  const library = { replies, ready, saving, error, update }
  provide(quickRepliesKey, library)
  return library
}

export function useQuickReplies() {
  const library = inject(quickRepliesKey)
  if (!library) throw new Error('Quick replies provider is missing')
  return library
}
