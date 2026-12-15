import { createReadStream } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { unlink, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { loadBatches } from '../workbook-batches.mjs'
import { inputError, openJobs } from './jobs.mjs'
import { createTestSession, publicTelegramError, saveAttachments, savePhoto, validateAttachmentDraft } from './session.mjs'
import { readTelegramSettings, removePairingFiles } from './tdlib.mjs'
import { createAccountPairing, registerPairedAccount } from './pairing.mjs'
import { readDraft } from '../../src/telegram/text-links.mjs'
import { pastedEmojis } from './paste-emojis.mjs'

const apiPrefix = '/api/telegram-test'
const maxBodyBytes = 7 * 1024 * 1024

function json(response, status, payload) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify(payload))
}

async function serveMedia(request, response, file) {
  const { size } = await stat(file.path)
  const { mime, name, view } = file.media
  response.setHeader('Cache-Control', 'private, no-store')
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Content-Type', mime)
  const disposition = view === 'file' ? 'attachment' : 'inline'
  const filename = encodeURIComponent(name.toWellFormed()).replace(/'/g, '%27')
  response.setHeader('Content-Disposition', disposition + "; filename*=UTF-8''" + filename)
  response.setHeader('Accept-Ranges', 'bytes')

  let start = 0
  let end = size - 1
  if (request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range)
    if (match?.[1]) {
      start = Number(match[1])
      if (match[2]) end = Math.min(end, Number(match[2]))
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]))
    }
    if (!match || (!match[1] && !match[2]) || start > end || start >= size) {
      response.writeHead(416, { 'Content-Range': 'bytes */' + size })
      return response.end()
    }
    response.statusCode = 206
    response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  response.setHeader('Content-Length', end - start + 1)
  if (request.method === 'HEAD' || !size) return response.end()
  await pipeline(createReadStream(file.path, { start, end }), response)
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodyBytes) throw new Error('Request too large')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON body')
  return body
}

export function telegramTestPlugin(env, createSession = createTestSession) {
  const settings = readTelegramSettings(env)
  const workspaceMode = Boolean(env.CRM_TELEGRAM_INBOX_PEER && settings.account)
  // Vite can configure the replacement before shutting down the old server.
  const devServers = []
  let closePreview
  function attach(server) {
    const sessions = new Map()
    const dir = join(process.env.LOCALAPPDATA || homedir(), 'SearchBlogers', 'Workspace')
    const identityStreams = new Set()
    const changedAccounts = new Set()
    let identityTimer
    function identityChanged(account) {
      if (!identityStreams.size) return
      changedAccounts.add(account)
      if (identityTimer) return
      identityTimer = setTimeout(() => {
        identityTimer = undefined
        const event = 'data: ' + JSON.stringify([...changedAccounts]) + '\n\n'
        changedAccounts.clear()
        for (const stream of identityStreams) {
          if (!stream.write(event)) stream.destroy()
        }
      }, 50)
    }
    let jobs, timer
    let loadedBatches = []
    let catalogRead
    let nextCatalogRead = 0
    let isBatchAuthor = () => false
    let restoredAccounts = false
    let stopping = false
    function operatorConfig(name) {
      const identity = jobs?.identityFor(name)
      const config = name === settings.account ? settings : { ...settings, inboxPeer: '', recipient: '', contactName: '', emptyInbox: true }
      return { ...config, emptyInbox: name !== settings.account, account: name, accountId: identity?.user_id, label: identity?.label, sessionKey: identity?.session_key || name }
    }
    function buildSession(config, enroll) {
      const session = createSession(config, () => jobs?.savedDialogs(config.account) ?? [], () => jobs?.chatStatuses(config.account) ?? new Map(),
        (chatId, messageId, text) => { if (workspaceMode) workspace().recordFirst(config.account, chatId, messageId, text) },
        user => {
          if (config.pairing) return enroll(config, user)
          if (!workspaceMode) return
          if (sessions.get(config.account) !== session) return false
          workspace().saveIdentity(config.account, user)
          config.accountId = user.id
          config.label = user.label
        }, undefined, {
          identityChanged: () => {
            if (!stopping && sessions.get(config.account) === session) identityChanged(config.account)
          },
          accountNotice: notice => {
            if (sessions.get(config.account) === session && !stopping) jobs?.recordAccountNotice(config.account, notice)
          },
          stageBindings: () => jobs?.stageBindings(config.account),
          saveStageBindings: entries => {
            if (!stopping && sessions.get(config.account) === session) jobs?.saveStageBindings(config.account, entries)
          },
          localBatchCopies: () => jobs?.localBatchCopies(config.account),
          removedIds: () => jobs?.removedDialogIds(config.account),
          localRemovalCursors: () => jobs?.localRemovalCursors(config.account),
          forget: (id, afterId) => workspace().forgetDialog(config.account, id, afterId),
          remember: id => workspace().rememberContact(config.account, id),
          isBatchAuthor: (id, usernames) => isBatchAuthor(id, usernames),
          markOld: id => workspace().markOldContact(config.account, id),
          liveMessage: message => jobs?.classifyLiveMessage(config.account, message),
        })
      return session
    }
    function sessionFor(name) {
      if (stopping) throw inputError('CRM завершает работу.')
      if (!sessions.has(name)) sessions.set(name, buildSession(operatorConfig(name)))
      return sessions.get(name)
    }
    const pairing = createAccountPairing(
      (key, enroll) => buildSession({ ...settings, account: '', recipient: '', inboxPeer: '', contactName: '', emptyInbox: true, sessionKey: key, pairing: true }, enroll),
      (config, session, user) => registerPairedAccount(workspace(), sessions, operatorConfig, config, session, user),
      removePairingFiles,
    )
    function workspace() {
      if (stopping) throw inputError('CRM завершает работу.')
      if (!workspaceMode) throw inputError('Рабочая область доступна в локальной CRM.')
      if (!jobs) {
        mkdirSync(dir, { recursive: true })
        jobs = openJobs(join(dir, 'queues.sqlite'), settings.account, sessionFor)
        timer = setInterval(jobs.tick, 1000)
        timer.unref()
        isBatchAuthor = jobs.batchMembership(loadedBatches)
      }
      return jobs
    }
    async function readCatalog() {
      const batches = await loadBatches(env.CRM_WORKBOOK_PATH)
      if (!workspaceMode) return batches
      const catalog = [...workspace().savedBatches(), ...batches]
      workspace().rememberBatches(catalog)
      return catalog
    }
    async function overview() {
      const work = workspace()
      // Keep the last verified catalog if the workbook is temporarily locked.
      if (env.CRM_WORKBOOK_PATH && !catalogRead && Date.now() >= nextCatalogRead) {
        catalogRead = readCatalog()
          .then(batches => { loadedBatches = batches })
          .catch(() => {})
          .finally(() => { nextCatalogRead = Date.now() + 15_000; catalogRead = undefined })
      }
      if (catalogRead) await catalogRead
      isBatchAuthor = work.batchMembership(loadedBatches)
      const data = work.summary()
      if (!restoredAccounts && settings.ready) {
        restoredAccounts = true
        for (const { name, label } of data.accounts) {
          if (label) void sessionFor(name).connect()
        }
      }
      const accounts = data.accounts.map(row => {
        const session = sessions.get(row.name)
        return { ...row, ready: Boolean(session?.isReady()), phase: session?.loginState().phase ?? 'idle',
          profile: session?.ownProfile(), unreadMessages: session?.unreadBatchMessages() ?? 0 }
      })
      const unreadMessages = accounts.reduce((total, row) => total + row.unreadMessages, 0)
      const namedBatches = loadedBatches.filter(b => b.name).map(b => ({ number:b.number, name:b.name, count:b.contacts.length }))
      return { ...data, namedBatches, primary: settings.account, accounts, unreadMessages }
    }
    server.middlewares.use(async (request, response, next) => {
      const route = request.url?.split('?')[0] ?? ''
      if (route !== apiPrefix && !route.startsWith(apiPrefix + '/')) return next()

      const localHost = /^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '')
      const origin = request.headers.origin
      if (!localHost || (origin && origin !== 'http://' + request.headers.host)) {
        return json(response, 403, { error: 'Тест Telegram доступен из локальной CRM.' })
      }

      const requested = new URL(request.url, 'http://localhost').searchParams.get('account')
      try {
        if (request.method === 'GET' && route === apiPrefix + '/identity-events') {
          if (stopping) return json(response, 503, { error: 'CRM завершает работу.' })
          response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
          response.write(': connected\n\n')
          identityStreams.add(response)
          response.once('close', () => identityStreams.delete(response))
          return
        }
        if (request.method === 'GET' && route === apiPrefix + '/workspace') return json(response,200,await overview())
        if (request.method === 'GET' && route === apiPrefix + '/catalog') {
          const batches = await readCatalog()
          return json(response,200,batches.filter(b => b.name || b.number >= 35).sort((a,b) => a.number-b.number)
            .map(b => ({ number:b.number, name:b.name, count:b.contacts.length })))
        }
        if (workspaceMode && !workspace().accounts().some(item => item.name === (requested || settings.account))) throw inputError('Аккаунт не найден.')
        if (request.method === 'GET' && route === apiPrefix + '/chat-folders') {
          if (!requested) throw inputError('Выберите подключённый аккаунт.')
          return json(response, 200, await sessionFor(requested).readChatFolderCatalog())
        }
      } catch (error) { return json(response,400,{ error: publicTelegramError(error) }) }
      const name = requested || settings.account
      const session = sessionFor(name)
      if (request.method === 'GET' && route === apiPrefix) return json(response, 200, session.snapshot())

      const media = /^\/api\/telegram-test\/media\/(self|[0-9]+)\/(avatar|[0-9]+)\/([0-9]+)$/.exec(route)
      const emoji = /^\/api\/telegram-test\/emoji-media\/([1-9]\d{0,18})\/(original|preview)$/.exec(route)
      if ((media || emoji) && (request.method === 'GET' || request.method === 'HEAD')) {
        const site = request.headers['sec-fetch-site']
        if (site && site !== 'same-origin' && site !== 'none') return json(response, 403, { error: 'Только для локальной CRM.' })
        try {
          const file = emoji ? await session.emojiMedia(emoji[1], emoji[2]) :
            await session.media(media[1] === 'self' ? 'self' : Number(media[1]), media[2] === 'avatar' ? 'avatar' : Number(media[2]), Number(media[3]))
          if (!file) return json(response, 404, { error: 'Вложение недоступно.' })
          return await serveMedia(request, response, file)
        } catch {
          if (!response.headersSent && !response.destroyed) return json(response, 503, { error: 'Не удалось загрузить вложение.' })
          return response.destroy()
        }
      }

      const actions = {
        'emoji-catalog': () => session.emojiCatalog(),
        'emoji-set': body => session.emojiSet(body.id),
        'emoji-remove-set': body => {
          if (workspaceMode && !requested) throw inputError('Выберите аккаунт для удаления набора.')
          return session.removeEmojiSet(body)
        },
        'emoji-resolve': body => session.resolveEmojis(body.ids),
        'paste-emojis': async body => ({ emojis: origin === 'http://' + request.headers.host && request.headers['x-crm-paste'] === '1'
          ? await pastedEmojis(body.digest, body.length) : [] }),
        connect: () => session.connect(),
        password: body => session.password(body.password),
        'change-account': () => session.changeAccount(),
        'search-contacts': body => {
          if (!workspaceMode || !requested) throw inputError('Выберите аккаунт для поиска контакта.')
          return session.searchContacts(body.query)
        },
        'open-contact': async body => {
          if (!workspaceMode || !requested) throw inputError('Выберите аккаунт для открытия диалога.')
          const dialog = await session.openContact(body.userId, body.username)
          workspace().rememberContact(name, body.userId)
          return { chatId: String(dialog.id), state: session.snapshot() }
        },
        send: body => session.send(body),
        'deletion-permission': body => session.deletionPermission(body.chatId, body.messageId),
        'message-options': body => session.messageOptions(body),
        'edit-message': body => session.editMessage(body),
        'pin-message': body => session.pinMessage(body),
        'pinned-messages': body => session.pinnedMessages(body),
        'forward-message': body => session.forwardMessage(body),
        'delete-message': body => session.deleteMessage(body),
        'mark-unread': body => session.activeDialog(body.chatId).setMarkedAsUnread(body.marked),
        archive: body => session.archive(body.chatId, body.archived),
        'chat-deletion-permissions': body => {
          if (!workspaceMode || !requested) throw inputError('Выберите аккаунт для удаления.')
          return session.chatDeletionScopes(body.chatId, body.selection)
        },
        'delete-chat': body => {
          if (!workspaceMode || !requested) throw inputError('Выберите аккаунт для удаления.')
          return session.deleteChat(body)
        },
        'distribute-replies': body => workspace().distributeReplies(body.legacy),
        'auto-distribution': body => {
          if (!requested || !workspaceMode) throw inputError('Выберите аккаунт для распределения.')
          return workspace().setAutoDistribution(name, body.enabled)
        },
        'start-distribution': body => workspace().startDistribution(body.legacy),
        'stop-distribution': body => workspace().stopDistribution(body.id),
        'chat-status': body => {
          session.activeDialog(body.chatId)
          workspace().setChatStatus(name, body.chatId, body.status)
        },
        emojis: body => session.emojis(body.query),
        view: body => session.markViewed(body.chatId, Number(body.messageId)),
        'pair-account': body => {
          if (!workspaceMode || !settings.ready) throw inputError('Заполните настройки Telegram в локальной CRM.')
          return pairing.handle(body)
        },
        'add-account': body => { workspace().addAccount(body.name); return overview() },
        control: body => { workspace().control(Number(body.batch),body.action,body.peer,body.campaignId); return overview() },
        'stop-all': body => {
          if (body.confirmed !== 'yes') throw inputError('Подтвердите остановку очереди.')
          workspace().stopAll(body.campaignIds, body.assignments)
          return { ok: true }
        },
        'open-batch-chats': async body => {
          if (!requested || !session.isReady()) throw inputError('Выберите подключённый аккаунт.')
          const catalog = await readCatalog()
          return workspace().openBatchChats(name, body.batch, catalog)
        },
        'assign-batch': async body => {
          if (!requested) throw inputError('Выберите аккаунт.')
          if (body.batch !== null && !(await readCatalog()).some(item => item.number === body.batch)) {
            throw inputError('Пачка отсутствует в проверенной таблице.')
          }
          const assignments = workspace().assign(name,body.batch,body.previous,body.previousOwner)
          return { ok:true, assignments }
        },
        'start-assigned': async body => {
          if (body.confirmed !== 'yes') throw inputError('Подтвердите отправку.')
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          const visible = readDraft(text).text
          const files = body.files === undefined ? [] : body.files
          const mode = body.attachmentMode === undefined ? 'grouped' : body.attachmentMode
          validateAttachmentDraft(files, mode, text)
          if ((body.photo && (files.length || visible.length > 1024)) || (!files.length && !body.photo && !visible.trim())) {
            throw inputError('Проверьте вложения и текст сообщения.')
          }
          const catalog = await readCatalog()
          const photo = body.photo ? await savePhoto(dir, body.photo) : ''
          const upload = files.length ? await saveAttachments(dir, files) : undefined
          try {
            workspace().startAssigned(body.assignments,catalog,text,photo,body.seconds, upload ? { files:upload.files, mode } : null)
          }
          catch (error) {
            if (photo) await unlink(photo).catch(() => {})
            if (upload) await upload.discard()
            throw error
          }
          return { ok:true }
        },
        enqueue: async body => {
          if (body.confirmed !== 'yes' || !requested || !session.isReady()) throw inputError('Подтвердите отправку с подключённого аккаунта.')
          const text = typeof body.text === 'string' ? body.text.trim() : ''
          const visible = readDraft(text).text
          if ((!visible.trim() && !body.photo) || visible.length > (body.photo ? 1024 : 4096)) throw inputError('Проверьте текст сообщения или подпись к фото.')
          const work = workspace()
          const batch = (await readCatalog()).find(item => item.number === Number(body.batch))
          if (!batch) throw inputError('Пачка отсутствует в проверенной таблице.')
          const photo = body.photo ? await savePhoto(dir, body.photo) : ''
          try { work.enqueue(name,batch,text,photo) } catch (err) {
            if (photo) await unlink(photo).catch(() => {})
            throw err
          }
          return overview()
        },
      }
      const key = route.slice(apiPrefix.length + 1)
      const action = Object.hasOwn(actions,key) ? actions[key] : undefined
      if (request.method !== 'POST' || !action) return json(response, 404, { error: 'Действие не найдено.' })
      if (!origin || !request.headers['content-type']?.startsWith('application/json')) {
        return json(response, 403, { error: 'Запустите действие из окна CRM.' })
      }

      let body
      try {
        body = await readBody(request)
      } catch {
        return json(response, 400, { error: 'Проверьте формат и размер запроса.' })
      }

      try {
        if (stopping) return json(response, 503, { error: 'CRM завершает работу.' })
        const result = await action(body)
        return json(response, 200, result ?? session.snapshot())
      } catch (error) {
        return json(response, 400, { error: publicTelegramError(error), sentAttachmentIndexes: error.sentAttachmentIndexes })
      }
    })

    return async function shutdown() {
      stopping = true
      clearTimeout(identityTimer)
      for (const stream of identityStreams) stream.end()
      identityStreams.clear()
      clearInterval(timer)
      if (jobs) jobs.stopDistribution(jobs.summary().distribution?.id)
      try {
        const results = await Promise.allSettled([pairing.close(), ...Array.from(sessions.values(), session => session.close())])
        const failure = results.find(result => result.status === 'rejected')
        if (failure) throw failure.reason
      } finally {
        await jobs?.close()
      }
    }
  }

  return {
    name: 'crm-telegram-test',
    configureServer(server) { devServers.push(attach(server)) },
    closeServer() { return devServers.shift()?.() },
    configurePreviewServer(server) { closePreview = attach(server) },
    closePreviewServer() { return closePreview?.() },
  }
}
