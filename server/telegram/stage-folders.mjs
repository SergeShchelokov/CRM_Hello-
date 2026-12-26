const labels = ['1 этап', '2 этап', '3 этап', 'Дубль']

export { labels as stageFolderLabels }

// Existing workspaces can first sync after the original stages have already been renamed.
const currentStages = new Map([['биохимия', labels[0]], ['чекап выбор', labels[1]], ['актив', labels[2]]])

function stageName(title) {
  const text = title.normalize('NFKC').toLowerCase().replace(/[\uFE0F\u20E3]/gu, '').trim()
  if (text === 'дубль') return 'Дубль'
  // Match the entire folder title. NFKC expands Ⅱ to II and № to No.
  const match = /^(0?[1-3]|i{1,3})(?:\s*[-‐‑–]\s*й)?\s*этап$/u.exec(text)
    ?? /^этап\s*(?:no\.?\s*|#\s*)?(0?[1-3]|i{1,3})$/u.exec(text)
  if (!match) return
  const numeral = match[1]
  return labels[(numeral.startsWith('i') ? numeral.length : Number(numeral)) - 1]
}

// TDLib chat_lists is membership. A chat position alone does not imply membership.
export function createStageFolders(client, ready, openMember) {
  const folders = new Map()
  const members = new Map()
  const pending = new Set()
  let catalogKnown = false
  let lastCatalog
  let bindings = new Map()
  let saveBindings
  let bootstrapAt = 0
  let changedDuringRead
  let draining = false

  function matches(id, folder) {
    return folders.has(folder) && members.get(id)?.has(folder) === true
  }
  function relevant(id) {
    return [...(members.get(id) ?? [])].some(folder => folders.has(folder))
  }
  async function drain() {
    if (!ready() || draining) return
    draining = true
    try {
      while (ready() && pending.size) {
        const id = pending.values().next().value
        try {
          if (relevant(id)) await openMember(id, () => ready() && relevant(id))
        } catch {
          // Retry transient failures with the rest of this folder on a later poll.
          for (const folder of folders.values()) if (matches(id, folder.id)) {
            folder.loaded = false
            folder.retryAt = Date.now() + 15000
          }
        } finally { pending.delete(id) }
      }
    } finally { draining = false }
  }
  function setLists(id, lists) {
    if (!(id > 0) || !Array.isArray(lists)) return
    const ids = lists.filter(list => list._ === 'chatListFolder').map(list => list.chat_folder_id)
    members.set(id, new Set(ids))
    if (relevant(id)) pending.add(id)
  }
  function update(event) {
    if (event._ === 'updateChatFolders') {
      catalogKnown = true
      lastCatalog = event
      const next = new Map()
      for (const info of event.chat_folders) {
        const label = info.name?.text?.text
        if (!label) continue
        const slot = bindings.get(info.id) ?? stageName(label) ?? currentStages.get(label.trim().toLowerCase())
        if (!slot) continue
        next.set(info.id, slot)
        const folder = folders.get(info.id) ?? { id: info.id, loaded: false, busy: false, retryAt: 0 }
        folder.label = label
        folder.slot = slot
        folders.set(info.id, folder)
      }
      for (const id of folders.keys()) if (!next.has(id)) folders.delete(id)
      if (next.size !== bindings.size || [...next].some(([id, slot]) => bindings.get(id) !== slot)) {
        saveBindings?.([...next])
      }
      bindings = next
      sync()
    } else if (event._ === 'updateNewChat') {
      changedDuringRead?.add(event.chat.id)
      setLists(event.chat.id, event.chat.chat_lists)
      void drain()
    } else if (event.chat_list?._ === 'chatListFolder' && event.chat_id > 0) {
      const id = event.chat_id, folder = event.chat_list.chat_folder_id
      changedDuringRead?.add(id)
      if (event._ === 'updateChatAddedToList') {
        if (!members.has(id)) members.set(id, new Set())
        members.get(id).add(folder)
        if (folders.has(folder)) pending.add(id)
        void drain()
      } else if (event._ === 'updateChatRemovedFromList') {
        if (!members.has(id)) members.set(id, new Set())
        members.get(id).delete(folder)
      }
    }
  }
  async function load(folder) {
    folder.busy = true
    const current = () => ready() && folders.get(folder.id) === folder
    try {
      const list = { _: 'chatListFolder', chat_folder_id: folder.id }
      const details = await client.invoke({ _: 'getChatFolder', chat_folder_id: folder.id })
      // Explicit members can have no position and therefore never appear in loadChats.
      for (const id of [...new Set([...details.pinned_chat_ids, ...details.included_chat_ids])]) {
        if (!current()) return
        if (id <= 0 || members.has(id)) continue
        const chat = await client.invoke({ _: 'getChat', chat_id: id })
        if (current() && !members.has(id)) setLists(id, chat.chat_lists)
      }
      while (current()) {
        try { await client.invoke({ _: 'loadChats', chat_list: list, limit: 100 }) }
        catch (error) { if (error.code === 404) break; throw error }
      }
      if (!current()) return
      for (const id of members.keys()) if (matches(id, folder.id)) pending.add(id)
      if (!folder.retryAt || Date.now() >= folder.retryAt) folder.loaded = true
      void drain()
    } catch {
      if (current()) folder.retryAt = Date.now() + 15000
    } finally { folder.busy = false }
  }
  async function bootstrap() {
    bootstrapAt = Infinity
    const previous = lastCatalog
    const current = () => ready() && previous === lastCatalog
    changedDuringRead = new Set()
    try {
      const state = await client.invoke({ _: 'getCurrentState' })
      if (!current()) return
      const catalog = state.updates.findLast(event => event._ === 'updateChatFolders')
      const chats = state.updates.filter(event => event._ === 'updateNewChat' && event.chat.id > 0)
      const entries = [...(catalog?.chat_folders ?? [])]
      // A chat can report a folder before it appears in the catalog. Verify its ID and title with TDLib.
      const known = new Set(entries.map(folder => folder.id))
      for (const { chat } of chats) {
        for (const list of chat.chat_lists ?? []) {
          const id = list.chat_folder_id
          if (list._ !== 'chatListFolder' || !(id > 0) || known.has(id)) continue
          known.add(id)
          const folder = await client.invoke({ _: 'getChatFolder', chat_folder_id: id }).catch(() => null)
          if (!current()) return
          if (folder?.name?.text?.text) entries.push({ id, name: folder.name })
        }
      }
      for (const { chat } of chats) {
        if (!changedDuringRead.has(chat.id)) setLists(chat.id, chat.chat_lists)
      }
      if (catalog || entries.length) update({ _: 'updateChatFolders', chat_folders: entries })
      else catalogKnown = true
    } catch { bootstrapAt = Date.now() + 15000 }
    finally {
      changedDuringRead = undefined
      if (bootstrapAt === Infinity) bootstrapAt = Date.now() + 60000
    }
  }
  function sync() {
    if (!ready()) return
    if (Date.now() >= bootstrapAt && (!catalogKnown || (bindings.size && new Set(bindings.values()).size < labels.length))) void bootstrap()
    for (const folder of folders.values()) {
      if (!folder.loaded && !folder.busy && Date.now() >= folder.retryAt) {
        folder.retryAt = 0
        void load(folder)
      }
    }
    void drain()
  }
  return {
    update, sync,
    bindAccount(saved, save) {
      bindings = new Map(saved)
      saveBindings = save
      if (lastCatalog) update(lastCatalog)
    },
    snapshot() {
      sync()
      return labels.flatMap(slot => {
        const groups = new Map()
        for (const folder of folders.values()) {
          if (folder.slot !== slot) continue
          // Keep the legacy combined tab for equivalent stage numerals only.
          const key = stageName(folder.label) ?? folder.id
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push(folder)
        }
        if (!groups.size) return [{ slot, label: slot, ids: [], id: null, status: catalogKnown ? 'missing' : 'loading' }]
        return [...groups.values()].map(group => {
          const ids = group.map(folder => folder.id)
          const tab = { slot, label: group[0].label, ids, id: ids[0] }
          if (group.some(folder => folder.retryAt)) return { ...tab, status: 'error' }
          const loading = group.some(folder => !folder.loaded) || [...pending].some(id => ids.some(folderId => matches(id, folderId)))
          return { ...tab, status: loading ? 'loading' : 'ready' }
        })
      })
    },
    idsFor: id => [...(members.get(id) ?? [])].filter(folder => folders.has(folder)),
    validate(chat, selected, slot) {
      const ids = Array.isArray(selected) ? selected : [selected]
      return labels.includes(slot) && chat.chat_lists?.some(list => list._ === 'chatListFolder'
        && ids.includes(list.chat_folder_id) && folders.get(list.chat_folder_id)?.slot === slot) === true
    },
  }
}
