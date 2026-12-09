// Only errors from a Telegram operation and notifications originating from Telegram
// can mark the sender. A recipient's privacy settings apply to that one chat.
export function noticeFromError(error) {
  const message = String(error?.message ?? '').trim()
  if (message === 'PEER_FLOOD') return { kind: 'spam' }
  if (message === 'FROZEN_METHOD_INVALID' || message === 'FROZEN_PARTICIPANT_MISSING') return { kind: 'frozen' }
  if (message === 'USER_RESTRICTED' || message === 'USER_DEACTIVATED_BAN') return { kind: 'blocked' }
  const wait = /^(?:FLOOD(?:_PREMIUM)?_WAIT(?:_(\d+))?|(?:Too Many Requests:\s*)?retry after (\d+))$/i.exec(message)
  if (wait || (Number(error?.code) === 429 && !/^SLOWMODE_WAIT/i.test(message))) {
    const seconds = Math.max(Number(wait?.[1] || wait?.[2] || 0), Number(error.retryAfter) || 0)
    return { kind: 'warning', seconds }
  }
}

function noticeFromText(text) {
  if (/your account (?:has been|is (?:now )?)\s*unfrozen|ваш аккаунт (?:был |теперь )?разморожен/i.test(text)) return { kind: 'unfrozen' }
  if (/no (?:limits|restrictions) (?:are )?(?:currently )?(?:placed )?on your account|your account is (?:no longer|not) (?:limited|restricted)|ограничения с вашего аккаунта сняты|на вашем аккаунте нет ограничений|ваш аккаунт (?:больше )?не ограничен/i.test(text)) return { kind: 'cleared' }
  if (/^(?:спам|spam)(?:\s*[:.!]|$)/i.test(text)) return { kind: 'spam' }
  if (/\bspam\b|спам/i.test(text) && /your (?:messages|account)|ваш(?:и|его|ем)? (?:сообщени|аккаунт)|spam warning|предупреждение о спаме/i.test(text)
      && /report(?:ed|s)|restrict|limit|warning|жалоб|пожалова|огранич|предупрежден/i.test(text)) {
    return { kind: 'spam' }
  }
  if (/(?:your|this) account (?:is|has been) (?:temporarily |permanently )?frozen|(?:ваш |этот )?аккаунт (?:был |временно )?заморожен/i.test(text)) return { kind: 'frozen' }
  if (/(?:your|this) account (?:is|has been) (?:now |temporarily |permanently )?(?:blocked|banned|restricted|limited)|(?:ваш |этот )?аккаунт (?:был |временно )?(?:заблокирован|ограничен)/i.test(text)) return { kind: 'blocked' }
  if (/^(?:account warning|warning|предупреждение)(?:\s*[:.!]|$)|(?:warning|предупреждение)[^.!?\n]{0,100}(?:account|messaging|sending|аккаунт|отправк)/i.test(text)) return { kind: 'warning' }
}

export function noticeFromUpdate(update) {
  if (update._ === 'updateMessageSendFailed') {
    const state = update.message?.sending_state
    const error = update.error ?? state?.error
    if (error) return noticeFromError({ ...error, retryAfter: state?.retry_after })
  }
  if (update._ === 'updateFreezeState') return { kind: update.is_frozen ? 'frozen' : 'unfrozen' }
  if (update._ === 'updateServiceNotification') {
    const type = String(update.type || '').toLowerCase()
    if (['spam', 'spam_warning', 'peer_flood'].includes(type)) return { kind: 'spam' }
    if (['block', 'account_blocked', 'account_banned', 'user_restricted'].includes(type)) return { kind: 'blocked' }
    const content = update.content
    const notice = noticeFromText(content?.text?.text ?? content?.caption?.text ?? '')
    if (notice) return notice
    if (type === 'warning' || type === 'account_warning') return { kind: 'warning' }
  }
  if (update._ === 'updateNewMessage') {
    const m = update.message
    if (m?.chat_id === 777000 && m.sender_id?._ === 'messageSenderUser' && m.sender_id.user_id === 777000
        && !m.is_outgoing && !m.forward_info) return noticeFromText(m.content?.text?.text ?? '')
  }
}
