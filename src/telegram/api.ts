export interface TelegramTestMessage {
  id: number
  date: number
  outgoing: boolean
  kind: 'text' | 'photo' | 'other'
  text: string
  state: 'sending' | 'sent' | 'failed'
}

export interface TelegramTestState {
  phase: 'setup' | 'idle' | 'connecting' | 'qr' | 'password' | 'ready' | 'wrong-account' | 'error'
  expectedAccount: string
  account: string
  recipient: string
  qrImage: string
  error: string
  messages: TelegramTestMessage[]
}

type Action = 'connect' | 'password' | 'change-account' | 'send'

export async function telegramTestRequest(action?: Action, body: Record<string, string> = {}): Promise<TelegramTestState> {
  const response = await fetch('/api/telegram-test' + (action ? '/' + action : ''), action
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { cache: 'no-store' })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'Тест Telegram недоступен.')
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
