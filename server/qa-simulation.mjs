import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { basename, extname, join } from 'node:path'
import { inputError } from './telegram/jobs.mjs'
import { saveAttachments, sendAttachmentGroups, validateAttachmentDraft } from './telegram/session.mjs'
import { stageFolderLabels } from './telegram/stage-folders.mjs'
import { sectionIssue, sections } from '../src/telegram/sections.mjs'
import { readDraft } from '../src/telegram/text-links.mjs'

export function openSimulation(directory, accounts) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(join(directory, 'simulation.sqlite'))
  db.exec(`CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, account TEXT NOT NULL, chat INTEGER NOT NULL,
    date INTEGER NOT NULL, draft TEXT NOT NULL, file TEXT, album TEXT, reply INTEGER);
    CREATE INDEX IF NOT EXISTS messages_dialog ON messages(account,chat,id);
    CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY, offset INTEGER NOT NULL);
    INSERT OR IGNORE INTO clock VALUES (1,0)`)
  let offset = db.prepare('SELECT offset FROM clock WHERE id=1').get().offset
  const now = () => Date.now() + offset
  const insert = db.prepare('INSERT INTO messages(account,chat,date,draft,file,album,reply) VALUES(?,?,?,?,?,?,?)')

  function session(config, savedDialogs, statuses, recordSent) {
    const card = accounts.find(row => row.account === config.account)
    if (!card) return { isReady: () => false, connectedDialogs: () => [], close() {} }
    const self = { id: card.id, name: card.name, avatarId: card.avatarId, status: { _: 'qaSimulation' } }
    function dialogs() {
      return savedDialogs().map(row => ({ id: row.chatId, profile: row.profile, peer: row.profile?.telegram || row.username || '' }))
    }
    function activeDialog(id) {
      const found = dialogs().find(row => String(row.id) === String(id))
      if (!found) throw inputError('Выберите диалог стенда.')
      return found
    }
    function snapshot() {
      const classification = statuses()
      const messages = new Map()
      for (const row of db.prepare('SELECT * FROM messages WHERE account=? ORDER BY id').all(card.account)) {
        const file = row.file && JSON.parse(row.file)
        const media = file && !file.sections ? { id: row.id, view: file.photo ? 'image' : 'file', name: file.name } : undefined
        const message = { id: row.id, date: row.date, outgoing: true, kind: media ? (file.photo ? 'photo' : 'other') : 'text',
          label: file?.name || '', ...readDraft(row.draft), media, state: 'sent', albumId: row.album || undefined, replyToId: row.reply || undefined }
        if (file?.sections) {
          message.sections = sections(message.text)
          message.photos = file.photos.map((_, i) => ({ id: i + 1 }))
        }
        if (!messages.has(row.chat)) messages.set(row.chat, [])
        messages.get(row.chat).push(message)
      }
      return { phase: 'ready', localChatRemoval: true, self, expectedAccount: card.label, account: card.label, recipient: '', qrImage: '', error: '', messages: [],
        stageFolders: stageFolderLabels.map(label => ({ slot: label, label, id: null, ids: [], status: 'missing' })),
        dialogs: dialogs().map(row => ({ id: String(row.id), profile: row.profile, title: row.peer, recipient: row.peer,
          username: row.peer.replace(/^@/, ''), classification: classification.get(String(row.id)), archived: false, avatarId: 0,
          unreadCount: 0, lastReadInbox: 0, messages: messages.get(row.id) || [] })) }
    }
    async function deliver(dialog, text, photo, attachments, beforeNextGroup, replyId) {
      function append(files, caption) {
        const album = files.length > 1 ? randomUUID() : null
        for (const [index, file] of (files.length ? files : [null]).entries()) {
          const draft = index === 0 ? caption : ''
          const result = insert.run(card.account, dialog.id, Math.floor(now() / 1000), draft, file ? JSON.stringify(file) : null, album, replyId || null)
          recordSent(dialog.id, Number(result.lastInsertRowid), readDraft(draft).text)
        }
      }
      if (attachments?.mode === 'interactive') {
        append([{ sections: true, photos: attachments.files }], text)
      } else if (attachments) {
        await sendAttachmentGroups(attachments.files, attachments.mode, (files, first) => append(files, first ? text : ''), beforeNextGroup)
      } else {
        append(photo ? [{ path: photo, name: basename(photo), photo: true }] : [], text)
      }
    }
    return {
      isReady: () => true, loginState: () => ({ phase: 'ready' }), ownProfile: () => self, unreadBatchMessages: () => 0,
      readChatFolderCatalog: () => ({ accountId: card.id, folders: [] }),
      connect() {}, close() {}, snapshot, activeDialog, connectedDialogs: dialogs,
      prepare(peer, profile, savedId) {
        const id = savedId || createHash('sha256').update(peer).digest().readUIntBE(0, 6) || 1
        return { id, peer, profile }
      },
      sendFirst: deliver,
      async send(body) {
        if (body.confirmed !== 'yes') throw inputError('Подтвердите тестовую отправку.')
        const dialog = activeDialog(body.chatId)
        const text = typeof body.text === 'string' ? body.text.trim() : ''
        const files = body.files ?? []
        const mode = body.attachmentMode ?? 'grouped'
        const interactive = mode === 'interactive'
        validateAttachmentDraft(files, interactive ? 'grouped' : mode, text)
        if (interactive) {
          const issue = sectionIssue(readDraft(text).text, files.every(file => /^data:image\/(jpeg|png);base64,/.test(file?.data)))
          if (issue) throw inputError(issue)
        }
        if (!files.length && !readDraft(text).text.trim()) throw inputError('Введите сообщение.')
        const upload = files.length ? await saveAttachments(directory, files) : null
        await deliver(dialog, text, '', (upload || interactive) && { files: upload?.files ?? [], mode }, undefined, body.replyToId)
      },
      media(chat, message, id) {
        if (chat === 'self' && message === 'avatar' && id === card.avatarId && id > 0) {
          return { path: join(directory, 'avatar-' + card.id + '-' + id + '.jpg'), media: { view: 'image', mime: 'image/jpeg', name: 'avatar.jpg' } }
        }
        const row = db.prepare('SELECT file FROM messages WHERE account=? AND chat=? AND id=?').get(card.account, chat, message)
        if (!row?.file) return
        const saved = JSON.parse(row.file)
        const file = saved.sections ? saved.photos[id - 1] : (message === id ? saved : null)
        if (!file) return
        const mime = file.photo ? (extname(file.path) === '.png' ? 'image/png' : 'image/jpeg') : 'application/octet-stream'
        return { path: file.path, media: { view: file.photo ? 'image' : 'file', mime, name: file.name } }
      },
      markViewed() {}, pinnedMessages: () => ({ messages: [] }),
      messageOptions: () => ({ reply: true, copy: true, quickReply: true, edit: false, pin: false, forward: false, deleteSelf: false, deleteAll: false }),
      emojiCatalog: () => ({ sets: [], quickReplyIds: [], accountLabel: card.label }), resolveEmojis: () => ({ emojis: [] }), emojis: () => ({ emojis: [] })
    }
  }
  return { directory, accounts, session, now, get offset() { return offset },
    skipRest(jobs) {
      const deadline = Math.min(...jobs.filter(job => job.state === 'running' && job.cooldownUntil > now()).map(job => job.cooldownUntil))
      if (!Number.isFinite(deadline)) throw inputError('Нет активной паузы между частями пачки.')
      offset = deadline - Date.now()
      db.prepare('UPDATE clock SET offset=? WHERE id=1').run(offset)
    },
    close() { db.close() }
  }
}
