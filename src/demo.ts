export type Status = 'new' | 'waiting' | 'interested' | 'declined' | 'review'

export const statusLabel: Record<Status, string> = {
  new: 'Новый',
  waiting: 'Ждём ответа',
  interested: 'Интересно',
  declined: 'Отказ',
  review: 'Уточнить',
}

export type Profile = {
  number: number
  instagram: string
  instagramUrl?: string
  telegram: string
  telegramUrl?: string
  city: string
  activity: string
  views: string
  telegramEvidence: string
  cityEvidence: string
  topic: string
  checked: string
  batch: number
}

export interface Message {
  direction: 'out' | 'in'
  text: string
  time: string
  images?: File[]
}

export type Lead = Profile & {
  status: Status
  messages: Message[]
  draft: string
  draftImages: File[]
  excluded?: boolean
}

export type Batch = { number: number; contacts: Profile[] }

export function hasFirstMessage(lead: Lead) {
  return lead.messages.some(message => message.direction === 'out')
}

export function canSendFirst(lead: Lead) {
  return Boolean(lead.telegramUrl && !lead.excluded && lead.status !== 'declined' && !hasFirstMessage(lead))
}

export function batchProgress(leads: Lead[]) {
  const sent = leads.filter(hasFirstMessage).length
  const excluded = leads.filter(lead => lead.excluded && !hasFirstMessage(lead)).length
  return { sent, excluded, pending: leads.length - sent - excluded }
}

export function firstDraft({ topic }: Profile): string {
  const format = /материнств|мамск|семейн/i.test(topic)
    ? 'семейного блога'
    : /ugc|распаковк|товар/i.test(topic)
      ? 'обзора продукта'
      : 'личного блога'

  return `Здравствуйте! Мы ищем авторов для сотрудничества с брендом. Увидели ваш профиль в Instagram и хотим предложить вам проект в формате ${format}. Если вам интересно, пришлём короткий бриф, сроки и условия.`
}

export function classifyReply(text: string): Status {
  const reply = text.trim().toLocaleLowerCase('ru')
  if (/не пишите|больше не беспокойте|удалите мой контакт/.test(reply)) return 'declined'

  const no = /^нет(?:$|[,.!\s])|не\s*интересн|не\s*актуальн|не рассматриваю|отказываюсь/.test(reply)
  const yes = /^да(?:$|[,.!\s])|пришлите [^.?!]*(?:бриф|условия|детали)|интересно|готова обсудить/.test(
    reply.replace(/не\s*интересно|не готова обсудить|не присылайте/g, ''),
  )
  const later = /не сейчас|позже|пока не/.test(reply)
  if (later || (yes && no)) return 'review'
  if (no) return 'declined'
  return yes ? 'interested' : 'review'
}

export function makeLead(profile: Profile): Lead {
  return { ...profile, status: 'new', messages: [], draft: firstDraft(profile), draftImages: [] }
}
