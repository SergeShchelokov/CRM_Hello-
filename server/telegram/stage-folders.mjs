export const stageFolderLabels = ['1 этап', '2 этап', '3 этап', 'Дубль']

function stageName(name) {
  const text = (name?.text?.text ?? '').normalize('NFKC').toLowerCase().replace(/[\uFE0F\u20E3]/gu, '').trim()
  if (text === 'дубль') return 'Дубль'
  // Match the entire folder title. NFKC expands Ⅱ to II and № to No.
  const match = /^(0?[1-3]|i{1,3})(?:\s*[-‐‑–]\s*й)?\s*этап$/u.exec(text)
    ?? /^этап\s*(?:no\.?\s*|#\s*)?(0?[1-3]|i{1,3})$/u.exec(text)
  if (!match) return
  const numeral = match[1]
  return stageFolderLabels[(numeral.startsWith('i') ? numeral.length : Number(numeral)) - 1]
}

// TDLib chat_lists is membership. A chat position alone does not imply membership.
export function createStageFolders(client, ready, openMember) {
  const folders = new Map()
  const members = new Map()
  const pending = new Set()
  let catalogKnown = false
  let bootstrapAt = 0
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
      const keep = new Set()
      for (const info of event.chat_folders) {
        const label = stageName(info.name)
        if (!label) continue
        keep.add(info.id)
        const folder = folders.get(info.id) ?? { id: info.id, loaded: false, busy: false, retryAt: 0 }
        folder.label = label
        folders.set(info.id, folder)
      }
      for (const id of folders.keys()) if (!keep.has(id)) folders.delete(id)
      sync()
    } else if (event._ === 'updateNewChat') {
      setLists(event.chat.id, event.chat.chat_lists)
      void drain()
    } else if (event.chat_list?._ === 'chatListFolder' && event.chat_id > 0) {
      const id = event.chat_id, folder = event.chat_list.chat_folder_id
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
    try {
      const state = await client.invoke({ _: 'getCurrentState' })
      if (!ready() || catalogKnown) return
      for (const event of state.updates) {
        if (event._ === 'updateNewChat' && !members.has(event.chat.id)) setLists(event.chat.id, event.chat.chat_lists)
      }
      update(state.updates.find(event => event._ === 'updateChatFolders') ?? { _: 'updateChatFolders', chat_folders: [] })
    } catch { bootstrapAt = Date.now() + 15000 }
  }
  function sync() {
    if (!ready()) return
    if (!catalogKnown && Date.now() >= bootstrapAt) void bootstrap()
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
    snapshot() {
      sync()
      return stageFolderLabels.map(label => {
        const group = [...folders.values()].filter(folder => folder.label === label)
        const ids = group.map(folder => folder.id)
        const tab = { label, ids, id: ids[0] ?? null }
        if (!group.length) return { ...tab, status: catalogKnown ? 'missing' : 'loading' }
        if (group.some(folder => folder.retryAt)) return { ...tab, status: 'error' }
        const loading = group.some(folder => !folder.loaded) || [...pending].some(id => ids.some(folderId => matches(id, folderId)))
        return { ...tab, status: loading ? 'loading' : 'ready' }
      })
    },
    idsFor: id => [...(members.get(id) ?? [])].filter(folder => folders.has(folder)),
    validate(chat, selected, label) {
      const ids = Array.isArray(selected) ? selected : [selected]
      return stageFolderLabels.includes(label) && chat.chat_lists?.some(list => list._ === 'chatListFolder'
        && ids.includes(list.chat_folder_id) && folders.get(list.chat_folder_id)?.label === label) === true
    },
  }
}
