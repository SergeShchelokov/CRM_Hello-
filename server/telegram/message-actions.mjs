import { formatDraft, telegramLinks, telegramEmojis, webUrl, writeDraft } from '../../src/telegram/text-links.mjs'

const textStyles = new Set(['textEntityTypeBold', 'textEntityTypeItalic', 'textEntityTypeUnderline', 'textEntityTypeStrikethrough', 'textEntityTypeSpoiler'])

function unavailable(message, code = 'TEST_MESSAGE_UNAVAILABLE') {
  return Object.assign(new Error(message), { code })
}

// TDLib entity offsets and JavaScript string offsets both count UTF-16 code units.
function editedText(original, text) {
  const before = original.text
  let start = 0
  let tail = 0
  while (start < Math.min(before.length, text.length) && before[start] === text[start]) start++
  while (tail < Math.min(before.length, text.length) - start && before.at(-1 - tail) === text.at(-1 - tail)) tail++
  const delta = text.length - before.length
  const entities = []
  for (const entity of original.entities ?? []) {
    const end = entity.offset + entity.length
    if (end <= start) entities.push(entity)
    else if (entity.offset >= before.length - tail) entities.push({ ...entity, offset: entity.offset + delta })
    else if (entity.offset <= start && end >= before.length - tail && entity.length + delta > 0 &&
      textStyles.has(entity.type._)) {
      entities.push({ ...entity, length: entity.length + delta })
    }
  }
  return { _: 'formattedText', text, entities }
}

function replaceWebLinks(entities, links) {
  const result = [...links]
  for (const entity of entities) {
    if (entity.type._ === 'textEntityTypeTextUrl' && webUrl(entity.type.url)) continue
    const end = entity.offset + entity.length
    const touched = links.filter(link => link.offset < end && entity.offset < link.offset + link.length)
    if (!touched.length) { result.push(entity); continue }
    if (textStyles.has(entity.type._)) {
      // A style may be nested with a link, but their ranges must never partially cross.
      const cuts = new Set([entity.offset, end])
      for (const link of touched) {
        if (link.offset > entity.offset) cuts.add(link.offset)
        if (link.offset + link.length < end) cuts.add(link.offset + link.length)
      }
      const points = [...cuts].sort((a, b) => a - b)
      for (let i = 1; i < points.length; i++)
        result.push({ ...entity, offset: points[i - 1], length: points[i] - points[i - 1] })
    } else if (['textEntityTypeBlockQuote', 'textEntityTypeExpandableBlockQuote'].includes(entity.type._) &&
               touched.every(link => entity.offset <= link.offset && link.offset + link.length <= end)) {
      result.push(entity)
    }
  }
  return result.sort((a, b) => a.offset - b.offset || b.length - a.length)
}

export function createMessageActions(client, chatId, findMessage, remember, forget, savedMessages) {
  const invoke = (method, id, fields = {}) => client.invoke({ _: method, chat_id: chatId, message_id: id, ...fields })
  function current(id) {
    const message = Number.isSafeInteger(id) && id > 0 && findMessage(id)
    if (!message)
      throw unavailable('Сообщение уже недоступно в этом чате.')
    return message
  }
  async function permissions(id) {
    const message = current(id)
    if (['sending', 'failed'].includes(message.state)) return {}
    const rights = await invoke('getMessageProperties', id)
    const item = current(id)
    return {
      reply: !!rights.can_be_replied,
      edit: !!(rights.can_be_edited && item.outgoing && (item.kind === 'text' || item.hasCaption)),
      pin: !!rights.can_be_pinned,
      copy: !!(rights.can_be_saved && item.text),
      quickReply: !!(rights.can_be_saved && !item.outgoing && (item.text?.trim() || item.media)),
      forward: !!rights.can_be_forwarded,
      deleteSelf: !!rights.can_be_deleted_only_for_self,
      deleteAll: !!rights.can_be_deleted_for_all_users,
      readDateAvailable: !!(item.outgoing && rights.can_get_read_date),
    }
  }
  async function requireRight(id, key) {
    if (!(await permissions(id))[key])
      throw unavailable('Telegram не разрешает это действие для выбранного сообщения.', key === 'deleteAll' ? 'TEST_REVOKE_UNAVAILABLE' : 'TEST_MESSAGE_PERMISSION')
    return current(id)
  }
  async function refreshPin(id) {
    const before = current(id)
    const message = await invoke('getMessage', id)
    if (message.id !== id || message.chat_id !== chatId) throw unavailable('Сообщение уже недоступно в этом чате.')
    const item = current(id)
    if (item === before) item.pinned = !!message.is_pinned
    return item
  }
  function actionIds(id, albumMessageIds) {
    if (albumMessageIds === undefined) return [id]
    const { albumId, outgoing } = current(id)
    if (!albumId || albumId === '0' || !Array.isArray(albumMessageIds) || albumMessageIds.length < 2 || albumMessageIds.length > 10 ||
        !albumMessageIds.includes(id) || new Set(albumMessageIds).size !== albumMessageIds.length ||
        !albumMessageIds.every(memberId => {
          const item = current(memberId)
          return item.albumId === albumId && item.outgoing === outgoing
        })) throw unavailable('Состав альбома изменился. Откройте его меню ещё раз.')
    return [...albumMessageIds].sort((a, b) => a - b)
  }
  async function remove(id, scope, albumMessageIds) {
    if (!['self', 'all'].includes(scope)) throw unavailable('Выберите способ удаления.')
    const ids = actionIds(id, albumMessageIds)
    await Promise.all(ids.map(member => requireRight(member, scope === 'all' ? 'deleteAll' : 'deleteSelf')))
    await client.invoke({ _: 'deleteMessages', chat_id: chatId, message_ids: ids, revoke: scope === 'all' })
    for (const member of ids) forget(member)
  }
  return {
    async messageOptions(id, albumMessageIds) {
      const ids = actionIds(id, albumMessageIds)
      const rights = await Promise.all(ids.map(permissions))
      const options = { ...rights[ids.indexOf(id)] }
      if (albumMessageIds) {
        const pinned = ids.find(member => current(member).pinned) ?? id
        const captions = rights.filter((_, index) => current(ids[index]).text)
        options.copy = captions.length > 0 && captions.every(item => item.copy)
        options.pin = rights[ids.indexOf(pinned)].pin
        for (const key of ['quickReply', 'forward', 'deleteSelf', 'deleteAll']) {
          options[key] = rights.every(item => item[key])
        }
      }
      let readAt
      if (options.readDateAvailable) {
        // Read-time privacy and age limits can change while the menu is open.
        try {
          const date = await invoke('getMessageReadDate', id)
          if (date._ === 'messageReadDateRead') readAt = date.read_date
        } catch { /* Other actions remain available. */ }
      }
      current(id)
      return { ...options, readAt }
    },
    canDeleteForAll: async id => (await permissions(id)).deleteAll === true,
    deleteForAll: id => remove(id, 'all'),
    deleteMessage: remove,
    async replyFields(id) {
      if (id === undefined) return {}
      await requireRight(id, 'reply')
      return { reply_to: { _: 'inputMessageReplyToMessage', message_id: id } }
    },
    async editMessage(id, draft, expectedText, expectedDraft) {
      const message = await requireRight(id, 'edit')
      const isText = message.kind === 'text'
      if (typeof draft !== 'string') throw unavailable('Проверьте текст сообщения.', 'TEST_INPUT')
      const rich = expectedDraft !== undefined ? formatDraft(draft) : undefined
      const text = rich?.text ?? draft
      if ((isText && !text.trim()) || text.length > (isText ? 4096 : 1024))
        throw unavailable('Проверьте длину текста или подписи.', 'TEST_INPUT')
      const raw = await invoke('getMessage', id)
      const original = isText ? raw.content.text : raw.content.caption
      if (raw.chat_id !== chatId || raw.id !== id || !original || original.text !== expectedText || current(id).text !== expectedText)
        throw unavailable('Сообщение изменилось. Откройте его ещё раз.')
      if (rich && writeDraft(original.text, telegramLinks(original), telegramEmojis(original)) !== expectedDraft)
          throw unavailable('Оформление сообщения изменилось. Откройте его ещё раз.')
      if (rich ? draft === expectedDraft : text === original.text) return
      const formatted = editedText(original, text)
      if (rich) {
        const retained = formatted.entities.filter(entity => entity.type._ !== 'textEntityTypeCustomEmoji')
        formatted.entities = replaceWebLinks(retained, rich.entities.filter(entity => entity.type._ === 'textEntityTypeTextUrl'))
          .concat(rich.entities.filter(entity => entity.type._ === 'textEntityTypeCustomEmoji'))
          .sort((a, b) => a.offset - b.offset || b.length - a.length)
      }
      const edited = isText
        ? await invoke('editMessageText', id, { input_message_content: { _: 'inputMessageText', text: formatted, link_preview_options: raw.content.link_preview_options } })
        : await invoke('editMessageCaption', id, { caption: formatted, show_caption_above_media: !!raw.content.show_caption_above_media })
      if (findMessage(id) === message && edited.id === id) remember(edited)
    },
    async pinMessage(id, pinned, onlyForSelf) {
      if (typeof pinned !== 'boolean' || typeof onlyForSelf !== 'boolean') throw unavailable('Выберите способ закрепления.', 'TEST_INPUT')
      if (!pinned && onlyForSelf && !savedMessages) throw unavailable('Для открепления в Telegram выберите «Открепить для всех».', 'TEST_INPUT')
      try {
        const item = await refreshPin(id)
        // is_pinned describes our side. A request for both sides still needs to reach Telegram.
        if (item.pinned === pinned && (!pinned || onlyForSelf || savedMessages)) return
        await requireRight(id, 'pin')
        if (pinned) await invoke('pinChatMessage', id, { disable_notification: true, only_for_self: onlyForSelf && !savedMessages })
        else await invoke('unpinChatMessage', id)
        if (findMessage(id) === item) item.pinned = pinned
        else if (findMessage(id) && current(id).pinned !== pinned) await refreshPin(id)
      } catch (error) {
        if (error.code !== 400 && error.code !== 403) throw error
        if (/^(?:CHAT|MESSAGE)[ _]NOT[ _]MODIFIED$/i.test(error.message)) {
          if ((await refreshPin(id)).pinned === pinned) return
          throw unavailable('Закрепление изменилось в Telegram. Откройте меню сообщения ещё раз.')
        }
        if (/PIN_RESTRICTED|CHAT_ADMIN_REQUIRED|CHAT_WRITE_FORBIDDEN|not enough rights|no write access|can't update pinned message/i.test(error.message))
          throw unavailable('Telegram не разрешает закреплять сообщения в этом чате.')
        if (/MESSAGE_ID_INVALID|message (?:is |was )?not found/i.test(error.message)) throw unavailable('Сообщение уже недоступно в этом чате.')
        if (/message.*can.t be pinned/i.test(error.message)) throw unavailable('Этот тип сообщения нельзя закрепить в Telegram.')
        const reason = /^[\x20-\x7e]{1,160}$/.test(error.message ?? '') ? error.message : 'код ' + error.code
        throw unavailable(`Telegram отклонил изменение закрепления (${reason}).`)
      }
    },
    async forwardTo(id, target, validateTarget, albumMessageIds) {
      const ids = actionIds(id, albumMessageIds)
      await Promise.all(ids.map(member => requireRight(member, 'forward')))
      validateTarget()
      const result = await client.invoke({ _: 'forwardMessages', from_chat_id: chatId, chat_id: target.id, message_ids: ids, send_copy: false })
      const sent = (result.messages ?? []).filter(message => message && message.chat_id === target.id)
      for (const message of sent) {
        // A completion update may already have replaced this temporary message ID.
        if (!message.sending_state) target.update({ _: 'updateNewMessage', message })
      }
      if (!sent.length) throw unavailable('Telegram не переслал сообщение в выбранный чат.')
      return sent.map(message => message.id)
    },
  }
}
