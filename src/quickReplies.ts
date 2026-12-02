import { inject, onMounted, provide, shallowRef, type InjectionKey } from 'vue'

export interface QuickReply {
  shortcut: string
  text: string
  images: File[]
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

function saveQuickReplies(replies: QuickReply[]) {
  return transact('readwrite', store => store.put(replies, 'all'))
}

export function quickReplyCommand(text: string) {
  return /^\/([\p{L}\p{N}_-]*)$/u.exec(text.trim())?.[1]?.toLowerCase()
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
