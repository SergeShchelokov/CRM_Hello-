import { messageText } from './media.mjs'

const offer = /сотрудничеств|сотруднича|коллаборац|рассмотреть предложени|интересен проект|интересно предложени|интересует предложени/
const optOut = /не пишите|больше не беспокойте|не беспокойте меня|удалите мой контакт|не присылайте (?:мне )?(?:сообщени|предложени)/
const decline = /не\s*интерес(?:но|ует|ен|на)|не\s*актуальн|не заинтересован|не подходит предложение|не рассматрива[юе]|отказываюсь|вынужден[аы]? отказаться|не (?:беру|берем) рекламу|не (?:сотрудничаю|готов[аы]? (?:обсудить|обсуждать|к сотрудничеству|сотрудничать))|не присылайте[^.!?]{0,32}(?:бриф|условия|подробности)/
const interest = /(?:^|[\s,!.(])интересно(?:$|[\s,!.)])|(?:пришлите|пришли|присылайте|отправьте|скиньте|можно|хочу узнать)[^.!?]{0,48}(?:бриф|условия|подробност|детали)|расскажите|готов[аы]? (?:обсудить|к сотрудничеству|сотрудничать)|давайте (?:обсудим|попробуем)|мне подходит|хочу (?:участвовать|сотрудничать)|(?:^|[ ,])соглас(?:на|ен)(?:$|[.! ,])/
const mixed = /не уверен|не очень интересно|не факт|не скажу|пока думаю|сомневаюсь|не сейчас|позже|подумаю|пока не|(?:^|[\s,])но\s|только (?:платно|за оплату)|на платной основе|а какой бюджет/
const limitedTerms = /(?:бартер|предоплат|срок|бюджет|цен[аеуы]|формат)[^.!?]{0,35}(?:не подходит|не интерес|не рассматриваю)|(?:не подходит|не интересует|не рассматриваю|не интересно)[^.!?]{0,35}(?:бартер|предоплат|формат|бюджет)/
const neutral = /^(?:спасибо(?: большое)?|понятно|хорошо|ок(?:ей)?|здравствуйте|добрый (?:день|вечер)|привет)[\s!.,]*$/u

function replyIntent(text, questionIsOffer) {
  const reply = text.toLocaleLowerCase('ru').replaceAll('ё','е').trim()
  if (!reply || mixed.test(reply) || limitedTerms.test(reply)) return 'review'
  if (decline.test(reply)) {
    const remainder = reply.replace(decline, '')
    return interest.test(remainder) ? 'review' : 'declined'
  }
  if (/не\s+(?:соглас|готов|хочу|подходит)|не\s+(?:надо|нужно|стоит)\s+(?:присылать|присылать мне|обсуждать)/.test(reply)) return 'review'
  if (interest.test(reply)) return 'interested'
  if (/^(?:да|нет)(?:[,!.\s]+спасибо)?[!.\s]*$/.test(reply)) {
    return questionIsOffer ? (reply.startsWith('да') ? 'interested' : 'declined') : 'review'
  }
  return neutral.test(reply) ? null : 'review'
}

export function isOffer(text, first = false) {
  const lower = text.toLocaleLowerCase('ru')
  const question = lower.split(/[.!]/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  return (first || offer.test(lower)) && !(question.includes('?') && /бартер|бюджет|срок|стоимост|дата публикации/.test(question))
}

export const replyContent = /^message(?:Text|RichMessage|Photo|Video|VideoNote|Audio|VoiceNote|Document|Sticker|AnimatedEmoji|Animation|Contact|Location|Venue|Poll|Dice|PaidMedia|Story)$/

export function classifyMessage(item, automatic, question, optedOut) {
  if (!replyContent.test(item.content?._)) return
  const text = messageText(item.content)
  if (item.is_outgoing) return { automatic, question: isOffer(text), optedOut }
  const refused = optedOut || optOut.test(text.toLocaleLowerCase('ru'))
  const intent = refused ? 'declined' : replyIntent(text, question)
  return { automatic: intent ?? (automatic === 'waiting' ? 'review' : automatic), question, optedOut: refused }
}

async function read(client, request, signal) {
  signal.throwIfAborted()
  let cancel
  const stopped = new Promise((_, reject) => { cancel = () => reject(signal.reason) })
  signal.addEventListener('abort', cancel, { once: true })
  try { return await Promise.race([client.invoke(request), stopped]) }
  finally { signal.removeEventListener('abort', cancel) }
}

export async function classifyHistory(client, chatId, checkpoint, signal, savePage) {
  if (!checkpoint?.first_id) return
  signal.throwIfAborted()
  const chat = await read(client, { _: 'getChat', chat_id: chatId }, signal)
  signal.throwIfAborted()
  const latest = chat.last_message?.id
  if (!latest || latest <= checkpoint.last_id) return

  let { last_id: cursor, automatic, question_offer: question, opted_out: optedOut } = checkpoint
  while (cursor < latest) {
    // A negative offset asks for the messages immediately NEWER than the stored ID.
    const page = await read(client, { _: 'getChatHistory', chat_id: chatId, from_message_id: cursor,
      offset: -99, limit: 100, only_local: false }, signal)
    signal.throwIfAborted()
    const previous = cursor
    let replies = 0
    for (const item of page.messages.slice().reverse()) {
      if (item.chat_id !== chatId || item.id <= cursor || item.id > latest) continue
      if (item.sending_state) continue
      cursor = item.id
      const decision = classifyMessage(item, automatic, question, optedOut)
      if (!decision) continue
      automatic = decision.automatic
      question = decision.question
      optedOut = decision.optedOut
      if (!item.is_outgoing) replies++
    }
    if (cursor === previous) break
    savePage({ previous, cursor, automatic, question, optedOut, replies })
  }
}
