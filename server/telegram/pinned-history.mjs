export function createPinnedHistory(client, chatId, toMessage) {
  let pins = new Map()
  const windows = new Map()
  let revision = 0
  let loading

  function invalidate() {
    revision++
    loading = undefined
  }
  async function read(version) {
    const found = new Map()
    let cursor = 0
    do {
      const page = await client.invoke({ _: 'searchChatMessages', chat_id: chatId, query: '',
        filter: { _: 'searchMessagesFilterPinned' }, from_message_id: cursor, offset: 0, limit: 100 })
      if (version !== revision) return list()
      for (const raw of page.messages) {
        if (raw.chat_id === chatId && raw.is_pinned) found.set(raw.id, toMessage(raw))
      }
      const next = page.next_from_message_id
      if (!next) break
      if (cursor && next >= cursor) throw new Error('Pinned message cursor did not advance')
      cursor = next
    } while (cursor)
    pins = found
    for (const id of windows.keys()) if (!pins.has(id)) windows.delete(id)
    return [...pins.values()].sort((a, b) => a.id - b.id)
  }
  function list() {
    if (!loading) {
      const version = revision
      loading = read(version).catch(error => {
        if (version === revision) loading = undefined
        throw error
      })
    }
    return loading
  }
  function requirePin(id) {
    const pin = Number.isSafeInteger(id) && pins.get(id)
    if (!pin) throw Object.assign(new Error('Сообщение больше не закреплено в этом чате.'), { code: 'TEST_MESSAGE_UNAVAILABLE' })
    return pin
  }
  return {
    get revision() { return revision },
    get(id) {
      if (pins.has(id)) return pins.get(id)
      for (const window of windows.values()) if (window.has(id)) return window.get(id)
    },
    list, invalidate,
    async around(id) {
      let page, target, version
      do {
        await list()
        target = requirePin(id)
        version = revision
        page = await client.invoke({ _: 'getChatHistory', chat_id: chatId, from_message_id: id, offset: -10, limit: 25, only_local: false })
      } while (version !== revision)
      const window = new Map([[id, target]])
      for (const raw of page.messages) if (raw.chat_id === chatId) window.set(raw.id, toMessage(raw))
      windows.set(id, window)
      return [...window.values()].sort((a, b) => a.id - b.id)
    },
    update(id, patch) {
      for (const window of windows.values()) if (window.has(id)) Object.assign(window.get(id), patch)
      if (pins.has(id)) {
        if (patch.pinned === false) pins.delete(id)
        else Object.assign(pins.get(id), patch)
      }
    },
    forget(id) {
      pins.delete(id)
      windows.delete(id)
      for (const window of windows.values()) window.delete(id)
    },
  }
}
