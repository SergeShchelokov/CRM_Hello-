const maxMessages = 30

export function normalizeUsername(value = '') {
  const username = value.trim().replace(/^@/, '').toLowerCase()
  return /^[a-z0-9_]{1,32}$/.test(username) ? username : ''
}

function hasUsername(user, username) {
  return user.usernames?.active_usernames?.some(name => normalizeUsername(name) === username) === true
}

function dialogError(message, code) {
  return Object.assign(new Error(message), { code })
}

function formatText(text) {
  return { _: 'formattedText', text, entities: [] }
}

function toMessage(message, state) {
  const content = message.content
  const sending = message.sending_state?._
  return {
    id: message.id,
    date: message.date,
    outgoing: message.is_outgoing,
    kind: content._ === 'messagePhoto' ? 'photo' : content._ === 'messageText' ? 'text' : 'other',
    text: content.text?.text ?? content.caption?.text ?? '',
    state: state ?? (sending === 'messageSendingStatePending' ? 'sending' : sending ? 'failed' : 'sent'),
  }
}

export async function openTestDialog(client, expectedUsername, recipientUsername = '') {
  const expected = normalizeUsername(expectedUsername)
  const recipient = normalizeUsername(recipientUsername)
  if (recipientUsername && !recipient) throw dialogError('Проверьте ник тестового адресата.', 'TEST_CHAT_INVALID')
  const account = await client.invoke({ _: 'getMe' })
  if (!expected || !hasUsername(account, expected)) {
    throw dialogError('Войдите в указанный для теста аккаунт Telegram.', 'UNEXPECTED_ACCOUNT')
  }

  const savedMessages = !recipient || hasUsername(account, recipient)
  const chat = savedMessages
    ? await client.invoke({ _: 'createPrivateChat', user_id: account.id, force: false })
    : await client.invoke({ _: 'searchPublicChat', username: recipient })
  if (chat.type._ !== 'chatTypePrivate') {
    throw dialogError('Для теста нужен личный диалог Telegram.', 'TEST_CHAT_INVALID')
  }
  if (!savedMessages) {
    const user = await client.invoke({ _: 'getUser', user_id: chat.type.user_id })
    if (user.type._ !== 'userTypeRegular' || !hasUsername(user, recipient)) {
      throw dialogError('Тестовый адресат должен быть личным аккаунтом с указанным ником.', 'TEST_CHAT_INVALID')
    }
  }

  const connectedAt = Math.floor(Date.now() / 1000)
  const messages = new Map()

  function remember(message, state) {
    if (message.chat_id !== chat.id || message.date < connectedAt) return
    messages.set(message.id, toMessage(message, state))
    if (messages.size > maxMessages) messages.delete(messages.keys().next().value)
  }

  async function send(content) {
    const message = await client.invoke({ _: 'sendMessage', chat_id: chat.id, input_message_content: content })
    remember(message)
    return message.id
  }

  return {
    snapshot: () => ({
      account: '@' + expected,
      recipient: savedMessages ? 'Избранное' : '@' + recipient,
      messages: [...messages.values()].sort((a, b) => a.date - b.date || a.id - b.id),
    }),
    update(update) {
      switch (update._) {
        case 'updateNewMessage':
          remember(update.message)
          break
        case 'updateMessageSendSucceeded':
        case 'updateMessageSendFailed':
          if (update.message.chat_id !== chat.id) return
          messages.delete(update.old_message_id)
          remember(update.message, update._ === 'updateMessageSendSucceeded' ? 'sent' : 'failed')
          break
        case 'updateDeleteMessages':
          if (update.chat_id !== chat.id || !update.is_permanent) return
          for (const id of update.message_ids) messages.delete(id)
          break
      }
    },
    sendText(text) {
      if (!text || text.length > 4096) throw dialogError('Введите от 1 до 4096 символов.', 'TEST_MESSAGE_INVALID')
      return send({ _: 'inputMessageText', text: formatText(text) })
    },
    sendPhoto(path, caption) {
      if (caption.length > 1024) throw dialogError('Подпись к фото должна быть до 1024 символов.', 'TEST_MESSAGE_INVALID')
      return send({
        _: 'inputMessagePhoto',
        photo: { _: 'inputPhoto', photo: { _: 'inputFileLocal', path } },
        caption: formatText(caption),
      })
    },
  }
}
