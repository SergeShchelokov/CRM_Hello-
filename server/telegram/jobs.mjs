import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { classifyMessage, isOffer } from './classification.mjs'
import { isMissingChat, normalizeUsername } from './conversation.mjs'
import { noticeFromError } from './account-notice.mjs'

import { readDraft } from '../../src/telegram/text-links.mjs'

const targetsSchema = `CREATE TABLE IF NOT EXISTS targets(campaign_id INTEGER NOT NULL, peer TEXT NOT NULL COLLATE NOCASE,
  profile TEXT NOT NULL, state TEXT NOT NULL, chat_id INTEGER, reason TEXT NOT NULL DEFAULT '',
  local_copy INTEGER NOT NULL DEFAULT 0, delivery_round INTEGER NOT NULL DEFAULT 0, UNIQUE(delivery_round,peer))`
const defaultIntervalSeconds = 10
const recipientsPerTurn = 20
const batchRestMs = 30 * 60_000
const categories = new Set(['interested', 'declined', 'waiting', 'review', 'new'])
export function inputError(message) { return Object.assign(new Error(message), { code: 'TEST_INPUT' }) }

export function openJobs(filename, primary, sessionFor, now = Date.now) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS operators(name TEXT PRIMARY KEY, next_at INTEGER NOT NULL DEFAULT 0, hold TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS saved_batches(number INTEGER PRIMARY KEY CHECK(number<0), name TEXT NOT NULL UNIQUE,
      source_batch INTEGER NOT NULL, source_round INTEGER NOT NULL, contacts TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_stage_bindings(account TEXT PRIMARY KEY, bindings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_account_notices(account TEXT NOT NULL, frozen INTEGER NOT NULL,
      kind TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(account,frozen));
    CREATE TABLE IF NOT EXISTS direct_contacts(account TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(account,user_id));
    CREATE TABLE IF NOT EXISTS removed_dialogs(account TEXT NOT NULL, chat_id INTEGER NOT NULL, PRIMARY KEY(account,chat_id));
    CREATE TABLE IF NOT EXISTS telegram_identities(account TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE, label TEXT NOT NULL,
      usernames TEXT NOT NULL, session_key TEXT);
    CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY, batch INTEGER NOT NULL, account TEXT NOT NULL, text TEXT NOT NULL, photo TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL);
    ${targetsSchema};
    CREATE TABLE IF NOT EXISTS chat_statuses(account TEXT NOT NULL, chat_id TEXT NOT NULL, automatic TEXT, manual TEXT, PRIMARY KEY(account, chat_id));
  `)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  // Older queues used the workbook batch number as the primary key for a single run.
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'id')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE campaigns RENAME COLUMN batch TO id;
      ALTER TABLE campaigns ADD COLUMN batch INTEGER;
      UPDATE campaigns SET batch=id;
      ALTER TABLE targets RENAME COLUMN batch TO campaign_id;
      COMMIT;`)
  }
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'delivery_round')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN delivery_round INTEGER NOT NULL DEFAULT 0')
  }
  db.exec(`DROP INDEX IF EXISTS reserved_batch;
    CREATE UNIQUE INDEX IF NOT EXISTS active_batch ON campaigns(batch) WHERE state IN ('running','paused');`)
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'interval_seconds')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN interval_seconds INTEGER')
  }
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'attachments')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN attachments TEXT')
  }
  db.exec(`CREATE TABLE IF NOT EXISTS batch_assignments(account TEXT PRIMARY KEY, batch INTEGER NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS queue_clock(id INTEGER PRIMARY KEY CHECK(id=1), next_at INTEGER NOT NULL);
    INSERT OR IGNORE INTO queue_clock VALUES(1, 0);
    CREATE TRIGGER IF NOT EXISTS clear_sent_batch_assignment AFTER UPDATE OF state ON campaigns
      WHEN NEW.state='done' BEGIN DELETE FROM batch_assignments WHERE batch=NEW.batch; END;`)
  if (!all('PRAGMA table_info(removed_dialogs)').some(column => column.name === 'hidden_after_id')) {
    db.exec('ALTER TABLE removed_dialogs ADD COLUMN hidden_after_id INTEGER')
  }
  if (!all('PRAGMA table_info(direct_contacts)').some(column => column.name === 'old_account')) {
    db.exec('ALTER TABLE direct_contacts ADD COLUMN old_account INTEGER NOT NULL DEFAULT 0')
  }
  if (!all('PRAGMA table_info(direct_contacts)').some(column => column.name === 'profile')) {
    db.exec('ALTER TABLE direct_contacts ADD COLUMN profile TEXT')
  }
  if (!all('PRAGMA table_info(targets)').some(column => column.name === 'local_copy')) {
    db.exec('ALTER TABLE targets ADD COLUMN local_copy INTEGER NOT NULL DEFAULT 0')
  }
  // Round zero keeps the original cross-batch deduplication. A manual repeat starts its own round.
  if (!all('PRAGMA table_info(targets)').some(column => column.name === 'delivery_round')) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`ALTER TABLE targets RENAME TO targets_before_rounds;
        ${targetsSchema};
        INSERT INTO targets(rowid,campaign_id,peer,profile,state,chat_id,reason,local_copy)
          SELECT rowid,campaign_id,peer,profile,state,chat_id,reason,local_copy FROM targets_before_rounds;
        DROP TABLE targets_before_rounds;
        COMMIT;`)
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  if (!all('PRAGMA table_info(targets)').some(column => column.name === 'confirmed_at')) {
    db.exec('ALTER TABLE targets ADD COLUMN confirmed_at INTEGER')
  }
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'cooldown_until')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN cooldown_until INTEGER NOT NULL DEFAULT 0')
  }
  // A scheduled break can survive a restart. An interrupted dispatch still needs review.
  db.exec(`UPDATE campaigns SET state='paused' WHERE state='running' AND (cooldown_until=0
      OR EXISTS (SELECT 1 FROM targets WHERE campaign_id=campaigns.id AND state IN ('sending','uncertain')));
    UPDATE targets SET state='uncertain', reason='CRM была закрыта во время отправки. Проверьте диалог.' WHERE state='sending';`)
  const columns = new Set(all('PRAGMA table_info(chat_statuses)').map(row => row.name))
  for (const column of ['first_id', 'last_id', 'question_offer', 'opted_out', 'legacy_adopted']) {
    if (!columns.has(column)) db.exec('ALTER TABLE chat_statuses ADD COLUMN ' + column + ' INTEGER')
  }
  run('INSERT OR IGNORE INTO operators(name) VALUES (?)', primary)
  const catalog = new Map()
  function rememberBatches(batches) {
    for (const batch of batches) catalog.set(batch.number, batch)
  }
  function savedBatches() {
    return all('SELECT number,name,source_batch AS sourceBatch,source_round AS sourceRound,contacts FROM saved_batches ORDER BY number').map(row => ({
      ...row, contacts: JSON.parse(row.contacts),
    }))
  }
  function sentBatchNumbers(round = null) {
    const numbers = all('SELECT DISTINCT batch FROM campaigns')
    const delivered = new Set(all(`WITH recipients AS (
      SELECT peer,state,chat_id FROM targets WHERE ? IS NULL OR delivery_round=?
    ) SELECT peer FROM recipients WHERE state='sent' OR chat_id IN
      (SELECT chat_id FROM recipients WHERE state='sent' AND chat_id IS NOT NULL)`, round, round).map(row => row.peer))
    const sent = new Set()
    for (const { batch } of numbers) {
      const contacts = catalog.get(batch)?.contacts
      if (contacts?.length && contacts.every(person => delivered.has(normalizeUsername(person.telegram)))) sent.add(batch)
    }
    return sent
  }

  const workers = new Map()
  const pendingWorkers = () => Promise.allSettled(Array.from(workers.values(), worker => worker.task))
  const autoAccounts = new Set()
  let closing = false
  function recordAccountNotice(account, notice) {
    if (!notice) return
    if (notice.kind === 'unfrozen' || notice.kind === 'cleared') {
      run('DELETE FROM telegram_account_notices WHERE account=? AND frozen=?', account, Number(notice.kind === 'unfrozen'))
      return
    }
    const frozen = notice.kind === 'frozen'
    const expires = notice.seconds > 0 ? now() + notice.seconds * 1000 : 0
    run(`INSERT INTO telegram_account_notices(account,frozen,kind,expires_at) VALUES(?,?,?,?)
      ON CONFLICT(account,frozen) DO UPDATE SET kind=excluded.kind,expires_at=excluded.expires_at`,
      account, Number(frozen), frozen ? 'blocked' : notice.kind, expires)
  }
  function accounts() {
    return all(`SELECT o.name, o.next_at, o.hold, i.label,
      COALESCE((SELECT n.kind FROM telegram_account_notices n WHERE n.account=o.name AND (n.expires_at=0 OR n.expires_at>?)
       ORDER BY n.frozen DESC LIMIT 1), CASE WHEN o.hold<>'' THEN 'warning' END) AS notice
      FROM operators o LEFT JOIN telegram_identities i ON i.account=o.name ORDER BY o.rowid`, now())
  }
  function identityFor(account) {
    return get('SELECT user_id, label, usernames, session_key FROM telegram_identities WHERE account=?', account)
  }
  function findAccount(user) {
    const byId = get('SELECT account FROM telegram_identities WHERE user_id=?', user.id)
    if (byId) return byId.account
    // Rows from the original nickname form have no verified Telegram ID yet.
    return user.usernames.find(name => get(`SELECT o.name FROM operators o LEFT JOIN telegram_identities i ON i.account=o.name
      WHERE o.name=? AND i.user_id IS NULL`, name))
  }
  function saveIdentity(name, user, sessionKey = null) {
    db.exec('BEGIN IMMEDIATE')
    try {
      run('INSERT OR IGNORE INTO operators(name) VALUES (?)', name)
      const saved = run(`INSERT INTO telegram_identities(account,user_id,label,usernames,session_key) VALUES (?,?,?,?,?)
        ON CONFLICT(account) DO UPDATE SET label=excluded.label,usernames=excluded.usernames,
        session_key=coalesce(excluded.session_key,telegram_identities.session_key) WHERE user_id=excluded.user_id`,
        name, user.id, user.label, JSON.stringify(user.usernames), sessionKey)
      if (!saved.changes) throw inputError('Этот аккаунт закреплён за другим пользователем Telegram.')
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function summary() {
    const jobs = all('SELECT id, batch, account, state, cooldown_until AS cooldownUntil FROM campaigns ORDER BY created DESC, id DESC')
    for (const job of jobs) {
      const rows = all('SELECT peer,state,reason FROM targets WHERE campaign_id=? ORDER BY rowid', job.id)
      job.total = rows.length
      job.sent = rows.filter(row => row.state === 'sent').length
      job.skipped = rows.filter(row => row.state === 'skipped').length
      job.current = rows.find(row => row.state === 'sending')?.peer ?? ''
      job.lastSent = rows.findLast(row => row.state === 'sent')?.peer ?? ''
      job.uncertain = rows.filter(row => row.state === 'uncertain')
    }
    const sent = sentBatchNumbers()
    // Older rows only have the start time of their campaign.
    const { dailySent } = get(`SELECT COUNT(DISTINCT COALESCE(t.chat_id, lower(t.peer))) AS dailySent
      FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE t.state='sent' AND date(COALESCE(t.confirmed_at,c.created)/1000,'unixepoch','+5 hours')
        =date(?/1000,'unixepoch','+5 hours')`, now())
    return { dailySent, accounts: accounts().map(row => ({ ...row, autoDistribute: autoAccounts.has(row.name) })), jobs,
      sentBatches: [...sent], assignments: assignments(), distribution: distributionState }
  }
  function profiles(account) {
    const saved = new Map()
    for (const row of all(`SELECT t.chat_id,t.profile FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.account=? AND t.chat_id IS NOT NULL ORDER BY c.id,t.rowid`, account)) {
      saved.set(row.chat_id, { chatId: row.chat_id, profile: JSON.parse(row.profile) })
    }
    return [...saved.values()]
  }
  function batchMembership(batches) {
    const handles = new Set()
    for (const batch of batches) {
      for (const author of batch.contacts) {
        const handle = normalizeUsername(author.telegram)
        if (handle) handles.add(handle)
      }
    }
    const ids = new Set()
    for (const { peer, chat_id } of all('SELECT peer,chat_id FROM targets')) {
      if (chat_id === null) handles.add(peer)
      else {
        ids.add(chat_id)
        // Once verified, this handle belongs to that ID even if Telegram later reassigns it.
        handles.delete(peer)
      }
    }
    return (id, usernames) => ids.has(id) || usernames.some(name => handles.has(normalizeUsername(name)))
  }
  function savedDialogs(account) {
    const removed = removedDialogIds(account)
    const saved = profiles(account).filter(row => !removed.has(row.chatId))
    const assigned = new Set(saved.map(row => row.chatId))
    const contacts = all(`SELECT d.user_id, d.old_account, d.profile, json_extract(i.usernames, '$[0]') AS username FROM direct_contacts d
      LEFT JOIN telegram_identities i ON i.user_id=d.user_id WHERE d.account=? ORDER BY d.rowid`, account)
    for (const { user_id, username, old_account, profile } of contacts) {
      if (!assigned.has(user_id)) saved.push({ chatId: user_id, direct: true, ...(profile && { profile: JSON.parse(profile) }), ...(username && { username }), ...(old_account && { oldAccount: true }) })
    }
    return saved
  }
  function rememberContact(account, userId) {
    db.exec('BEGIN IMMEDIATE')
    try {
      run('DELETE FROM removed_dialogs WHERE account=? AND chat_id=?', account, userId)
      run('INSERT OR IGNORE INTO direct_contacts(account,user_id) VALUES (?,?)', account, userId)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function markOldContact(account, userId) {
    run(`INSERT INTO direct_contacts(account,user_id,old_account) VALUES (?,?,1)
      ON CONFLICT(account,user_id) DO UPDATE SET old_account=1`, account, userId)
  }
  function removedDialogIds(account) {
    return new Set(all('SELECT chat_id FROM removed_dialogs WHERE account=?', account).map(row => row.chat_id))
  }
  function localRemovalCursors(account) {
    return new Map(all('SELECT chat_id,hidden_after_id FROM removed_dialogs WHERE account=? AND hidden_after_id IS NOT NULL', account)
      .map(row => [row.chat_id, row.hidden_after_id]))
  }
  function forgetDialog(account, chatId, afterId = null) {
    db.exec('BEGIN IMMEDIATE')
    try {
      run(`INSERT INTO removed_dialogs(account,chat_id,hidden_after_id) VALUES (?,?,?)
        ON CONFLICT(account,chat_id) DO UPDATE SET hidden_after_id=excluded.hidden_after_id`, account, chatId, afterId)
      run('DELETE FROM direct_contacts WHERE account=? AND user_id=?', account, chatId)
      run('DELETE FROM chat_statuses WHERE account=? AND chat_id=?', account, String(chatId))
      run(`UPDATE targets SET local_copy=0 WHERE local_copy=1 AND chat_id=?
        AND campaign_id IN (SELECT id FROM campaigns WHERE account=?)`, chatId, account)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function localBatchCopies(account) {
    const copies = new Map()
    const rows = all(`SELECT DISTINCT t.chat_id, c.id, c.batch, c.created, c.text
      FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.account=? AND t.local_copy=1 AND t.state='sent' AND t.chat_id IS NOT NULL
      ORDER BY c.created,c.id`, account)
    for (const row of rows) {
      if (!copies.has(row.chat_id)) copies.set(row.chat_id, [])
      copies.get(row.chat_id).push({
        campaignId: row.id, label: 'Копия из пачки №' + row.batch,
        batchStartedAt: Math.floor(row.created / 1000), ...readDraft(row.text),
      })
    }
    return copies
  }
  function chatStatuses(account) {
    return new Map(all('SELECT chat_id,first_id,automatic,manual FROM chat_statuses WHERE account=?', account)
      .map(row => [row.chat_id, { firstId: row.first_id, automatic: row.first_id ? row.automatic : null, manual: row.manual }]))
  }

  function setChatStatus(account, chatId, status) {
    if (status !== null && !categories.has(status)) throw inputError('Выберите категорию диалога.')
    run('INSERT INTO chat_statuses(account,chat_id,manual,legacy_adopted) VALUES (?,?,?,1) ON CONFLICT(account,chat_id) DO UPDATE SET manual=excluded.manual,legacy_adopted=1',
      account, chatId, status)
  }

  function recordFirst(account, chatId, messageId, text) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) throw inputError('Некорректный ID сообщения.')
    run(`INSERT INTO chat_statuses(account,chat_id,first_id,last_id,question_offer,opted_out,automatic) VALUES (?,?,?,?,?,0,'waiting')
      ON CONFLICT(account,chat_id) DO UPDATE SET first_id=excluded.first_id,last_id=excluded.last_id,
      question_offer=excluded.question_offer,opted_out=0,automatic='waiting'
      WHERE first_id IS NULL OR excluded.first_id < first_id`, account, String(chatId), messageId, messageId, Number(isOffer(text, true)))
  }

  let distributionState = null
  function setAutoDistribution(account, enabled) {
    if (typeof enabled !== 'boolean' || !get('SELECT 1 FROM operators WHERE name=?', account)) {
      throw inputError('Выберите аккаунт и режим распределения.')
    }
    if (enabled) autoAccounts.add(account)
    else autoAccounts.delete(account)
    return { enabled }
  }

  function classifyLiveMessage(account, message) {
    if (closing || !autoAccounts.has(account) || message.sending_state || !Number.isSafeInteger(message.id)) return
    const chatId = String(message.chat_id)
    const checkpoint = get("SELECT question_offer, opted_out FROM chat_statuses WHERE account=? AND chat_id=? AND first_id IS NOT NULL AND last_id<? AND automatic='waiting' AND manual IS NULL",
      account, chatId, message.id)
    if (!checkpoint) return
    const decision = classifyMessage(message, 'waiting', checkpoint.question_offer, checkpoint.opted_out)
    if (decision) {
      run('UPDATE chat_statuses SET automatic=?, last_id=?, question_offer=?, opted_out=? WHERE account=? AND chat_id=?',
        decision.automatic, message.id, Number(decision.question), Number(decision.optedOut), account, chatId)
    }
  }

  let distribution
  let controller
  async function distribute(legacy, signal, result) {
    for (const { name } of accounts()) {
      if (signal.aborted) break
      const session = sessionFor(name)
      if (!session.isReady()) { result.offline.push(name); continue }
      for (const dialog of session.connectedDialogs()) {
        if (signal.aborted) break
        try {
          const id = String(dialog.id)
          const key = name + '/' + id
          if (categories.has(legacy?.[key])) {
            run(`INSERT INTO chat_statuses(account,chat_id,manual,legacy_adopted) VALUES (?,?,?,1)
              ON CONFLICT(account,chat_id) DO UPDATE SET manual=coalesce(manual,excluded.manual),legacy_adopted=1
              WHERE coalesce(legacy_adopted,0)=0`, name, id, legacy[key])
            result.migrated.push(key)
          }
          const checkpoint = get('SELECT * FROM chat_statuses WHERE account=? AND chat_id=?', name, id)
          if (!checkpoint?.first_id) { result.untracked++; continue }
          if (!session.isReady()) { result.failed++; continue }
          let changed = false
          await dialog.classifyReplies(checkpoint, signal, page => {
            signal.throwIfAborted()
            const saved = run(`UPDATE chat_statuses SET automatic=?,last_id=?,question_offer=?,opted_out=?
              WHERE account=? AND chat_id=? AND first_id=? AND last_id=?`, page.automatic, page.cursor, Number(page.question),
              Number(page.optedOut), name, id, checkpoint.first_id, page.previous)
            if (!saved.changes) throw inputError('Начало переписки изменилось. Повторите распределение.')
            if (!changed && page.replies) { result.processed++; changed = true }
            result.replies += page.replies
          })
        } catch { if (!signal.aborted) result.failed++ }
      }
    }
    return result
  }

  function startDistribution(legacy = {}) {
    if (distributionState?.running) return distributionState
    const active = new AbortController()
    controller = active
    const result = { processed: 0, replies: 0, untracked: 0, failed: 0, offline: [], migrated: [], stopped: false }
    const state = { id: randomUUID(), running: true, result }
    distributionState = state
    // A pending TDLib read may finish after Stop. Its aborted signal prevents further reads or commits.
    distribution = distribute(legacy, active.signal, result).catch(() => { if (!active.signal.aborted) result.failed++ })
      .finally(() => { state.running = false })
    return state
  }

  function stopDistribution(id) {
    if (distributionState?.running && distributionState.id === id) {
      controller.abort()
      distributionState.running = false
      distributionState.result.stopped = true
    }
    return distributionState
  }

  function addAccount(raw) {
    const name = typeof raw === 'string' ? normalizeUsername(raw) : ''
    if (!name) throw inputError('Укажите @username аккаунта Telegram.')
    run('INSERT OR IGNORE INTO operators(name) VALUES (?)', name)
    return name
  }
  function assignments() {
    return all(`SELECT a.account,a.batch FROM operators o JOIN batch_assignments a ON a.account=o.name ORDER BY o.rowid`)
  }
  function assign(account, batch, previous, previousOwner) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = get('SELECT batch FROM batch_assignments WHERE account=?', account)?.batch ?? null
      if (current !== previous) throw inputError('Назначение уже изменилось. Откройте выбор пачки снова.')
      if (!get('SELECT 1 FROM operators WHERE name=?', account)) throw inputError('Аккаунт не найден.')
      if (batch !== null && (!Number.isSafeInteger(batch) || (batch < 35 && !get('SELECT 1 FROM saved_batches WHERE number=?', batch)))) throw inputError('Выберите пачку начиная с №35.')
      if (batch !== null && get("SELECT 1 FROM campaigns WHERE account=? AND state IN ('running','paused')", account)) {
        throw inputError('У аккаунта уже есть пачка в очереди.')
      }
      if (batch !== null && previousOwner !== undefined) {
        const owner = get('SELECT account FROM batch_assignments WHERE batch=?', batch)?.account ?? null
        if (owner !== previousOwner) throw inputError('Назначение уже изменилось. Откройте выбор пачки снова.')
      }
      run('DELETE FROM batch_assignments WHERE account=? OR batch=?', account, batch)
      if (batch !== null) run('INSERT INTO batch_assignments(account,batch) VALUES(?,?)', account, batch)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return assignments()
  }
  async function openBatchChats(account, number, catalog) {
    const assigned = get('SELECT batch FROM batch_assignments WHERE account=?', account)
    if (!assigned || assigned.batch !== number) throw inputError('Назначение изменилось. Откройте меню аккаунта снова.')
    const batch = catalog.find(item => item.number === number)
    if (!batch) throw inputError('Пачка отсутствует в проверенной таблице.')
    const session = sessionFor(account)
    const ownNames = new Set([account, ...JSON.parse(identityFor(account)?.usernames ?? '[]')])
    const saved = new Map(savedDialogs(account).filter(row => row.profile)
      .map(row => [normalizeUsername(row.profile.telegram), row]))
    // Removed dialogs are absent from the inbox, but the batch still owns its verified IDs.
    const batchChatIds = new Map(all(`SELECT t.peer, t.chat_id FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.account=? AND c.batch=? AND t.chat_id IS NOT NULL ORDER BY c.id, t.rowid`, account, number)
      .map(row => [row.peer, row.chat_id]))
    const reopenIds = removedDialogIds(account)
    const connected = new Set(session.connectedDialogs().map(dialog => dialog.id))
    const seen = new Set()
    const chatIds = new Set()
    let unavailable = 0
    for (const profile of batch.contacts) {
      const peer = normalizeUsername(profile.telegram)
      if (!peer) { unavailable++; continue }
      if (seen.has(peer) || ownNames.has(peer)) continue
      seen.add(peer)
      const existing = saved.get(peer)
      const savedId = batchChatIds.get(peer) ?? existing?.chatId
      if (existing?.profile.batch === number && existing.chatId === savedId && connected.has(savedId) && !reopenIds.has(savedId)) {
        chatIds.add(String(savedId))
        continue
      }
      let dialog
      try { dialog = await session.prepare(peer, profile, savedId, reopenIds) }
      catch (error) {
        if (!isMissingChat(error) && error.code !== 'TEST_CHAT_INVALID' && error.code !== 'TEST_CHAT_NOT_FOUND') throw error
        unavailable++
        continue
      }
      const savedContact = run(`INSERT INTO direct_contacts(account,user_id,profile)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM removed_dialogs WHERE account=? AND chat_id=?)
        ON CONFLICT(account,user_id) DO UPDATE SET profile=excluded.profile`,
        account, dialog.id, JSON.stringify(profile), account, dialog.id)
      if (savedContact.changes) chatIds.add(String(dialog.id))
      else unavailable++
    }
    return { chatIds: [...chatIds], unavailable }
  }
  function addCampaign(account, batch, text, photo, seconds, created = now(), attachments = null) {
    if (!get('SELECT 1 FROM operators WHERE name=?', account)) throw inputError('Выберите подключённый аккаунт.')
    const senderNames = new Set([account, ...JSON.parse(identityFor(account)?.usernames ?? '[]')])
    const previous = get('SELECT id, account, state, delivery_round FROM campaigns WHERE batch=? ORDER BY id DESC LIMIT 1', batch.number)
    rememberBatches([batch])
    const repeat = previous && sentBatchNumbers(previous.delivery_round).has(batch.number)
    if (previous?.state === 'running' || previous?.state === 'paused') throw inputError('По этой пачке уже идёт рассылка.')
    // Older queues marked a run done even when some recipients were skipped.
    if (previous?.state === 'done' && !repeat) run("UPDATE campaigns SET state='stopped' WHERE id=?", previous.id)
    if (previous && workers.get(previous.account)?.campaignId === previous.id) {
      throw inputError('Предыдущая отправка ещё завершается. Повторите запуск через несколько секунд.')
    }
    const sourceBatch = batch.sourceBatch ?? batch.number
    if (previous || batch.sourceBatch) {
      // Keep a chat opened by the previous operator when its unsent recipient moves to another run.
      run(`INSERT INTO direct_contacts(account,user_id,profile)
        SELECT c.account,t.chat_id,t.profile FROM targets t JOIN campaigns c ON c.id=t.campaign_id
        LEFT JOIN saved_batches s ON s.number=c.batch
        WHERE coalesce(s.source_batch,c.batch)=? AND c.state='stopped' AND c.account<>? AND (t.state='pending' OR (t.state='skipped' AND t.reason='Адресат недоступен'))
        AND t.chat_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM removed_dialogs r WHERE r.account=c.account AND r.chat_id=t.chat_id)
        ON CONFLICT(account,user_id) DO UPDATE SET profile=coalesce(direct_contacts.profile,excluded.profile)`, sourceBatch, account)
    }
    const campaignId = run("INSERT INTO campaigns(batch,account,text,photo,state,created,interval_seconds,attachments) VALUES (?,?,?,?, 'running', ?,?,?)",
      batch.number, account, text, photo, created, seconds, attachments ? JSON.stringify(attachments) : null).lastInsertRowid
    const round = repeat ? campaignId : previous?.delivery_round ?? batch.sourceRound ?? 0
    if (round) run('UPDATE campaigns SET delivery_round=? WHERE id=?', round, campaignId)
    let count = 0
    for (const profile of batch.contacts) {
      const peer = normalizeUsername(profile.telegram)
      if (!peer || senderNames.has(peer)) continue
      if (batch.sourceBatch && round === batch.sourceRound && get(`SELECT 1 FROM targets WHERE state IN ('sent','sending','uncertain')
        AND (peer=? OR chat_id IN (SELECT chat_id FROM targets WHERE peer=? AND chat_id IS NOT NULL))`, peer, peer)) continue
      count += Number(run(`INSERT INTO targets(campaign_id,peer,profile,state,delivery_round,chat_id)
        VALUES (?,?,?,'pending',?,(SELECT t.chat_id FROM targets t JOIN campaigns c ON c.id=t.campaign_id
          WHERE ?>0 AND c.batch=? AND t.peer=? AND t.chat_id IS NOT NULL ORDER BY c.id DESC LIMIT 1))
        ON CONFLICT(delivery_round,peer) DO UPDATE SET campaign_id=excluded.campaign_id, profile=excluded.profile, state='pending', reason=''
        WHERE (targets.state='pending' OR (targets.state='skipped' AND targets.reason='Адресат недоступен'))
          AND targets.campaign_id IN
          (SELECT c.id FROM campaigns c LEFT JOIN saved_batches s ON s.number=c.batch WHERE coalesce(s.source_batch,c.batch)=? AND c.state='stopped')`,
        campaignId,peer,JSON.stringify(profile),round,round,batch.number,peer,sourceBatch).changes)
    }
    if (!count) throw inputError('В пачке №' + batch.number + ' нет новых получателей с личным Telegram.')
  }
  function enqueue(account, batch, text, photo) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (get('SELECT 1 FROM batch_assignments WHERE batch=?',batch.number)) throw inputError('Эта пачка уже назначена.')
      addCampaign(account, batch, text, photo, null)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function startAssigned(expected, catalog, text, photo, seconds, attachments = null) {
    if (![0,1,2].includes(seconds)) throw inputError('Выберите интервал отправки.')
    db.exec('BEGIN IMMEDIATE')
    try {
      const rows = assignments()
      if (!rows.length || !Array.isArray(expected) || rows.length !== expected.length ||
          rows.some((row,i) => row.account !== expected[i]?.account || row.batch !== expected[i]?.batch)) {
        throw inputError('Список назначений изменился. Проверьте очередь.')
      }
      if (get("SELECT 1 FROM campaigns WHERE state IN ('running','paused')")) throw inputError('Сначала завершите текущую очередь.')
      const created = now()
      for (const row of rows) {
        if (!sessionFor(row.account).isReady()) throw inputError('Подключите аккаунт ' + row.account + '.')
        const batch = catalog.find(item => item.number === row.batch)
        if (!batch) throw inputError('Пачка №' + row.batch + ' отсутствует в каталоге.')
        addCampaign(row.account, batch, text, photo, seconds, created, attachments)
      }
      run('DELETE FROM batch_assignments')
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function control(batch, action, peer, campaignId) {
    const job = get('SELECT * FROM campaigns WHERE batch=? ORDER BY id DESC LIMIT 1', batch)
    if (campaignId !== undefined && job?.id !== campaignId) throw inputError('Список пачек изменился. Обновите карточку.')
    if (action === 'stop' && job?.state === 'stopped') return
    if (!job || !['running','paused'].includes(job.state)) throw inputError('Активная пачка не найдена.')
    if (action === 'stop') {
      run("UPDATE campaigns SET state='stopped',cooldown_until=0 WHERE id=?", job.id)
      const worker = workers.get(job.account)
      if (worker?.campaignId === job.id) worker.controller.abort()
    } else if (action === 'pause') run("UPDATE campaigns SET state='paused' WHERE id=?",job.id)
    else if (action === 'resume') {
      if (get("SELECT 1 FROM targets WHERE campaign_id=? AND state='uncertain'",job.id)) throw inputError('Сначала проверьте результат незавершённой отправки.')
      run("UPDATE operators SET hold='' WHERE name=?",job.account)
      run("UPDATE campaigns SET state='running' WHERE id=?",job.id)
    } else if (action === 'skip' || action === 'sent') {
      if (action === 'sent') confirmDelivery(job, peer, 'uncertain')
      else run("UPDATE targets SET state='skipped',reason='' WHERE campaign_id=? AND peer=? AND state='uncertain'", job.id, peer)
      if (job.interval_seconds !== null) finishIfSettled(job)
    } else throw inputError('Неизвестное действие.')
  }

  function stopAll(campaignIds, expectedAssignments) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const active = all("SELECT id FROM campaigns WHERE state IN ('running','paused')")
      // A confirmation from an older tab must not cancel a newly started queue.
      if (!Array.isArray(campaignIds) || active.some(job => !campaignIds.includes(job.id)) ||
          !Array.isArray(expectedAssignments) || assignments().some(row =>
            !expectedAssignments.some(item => item?.account === row.account && item.batch === row.batch))) {
        throw inputError('Очередь изменилась. Откройте подтверждение ещё раз.')
      }
      run("UPDATE campaigns SET state='stopped',cooldown_until=0 WHERE state IN ('running','paused')")
      run('DELETE FROM batch_assignments')
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    for (const worker of workers.values()) worker.controller.abort()
  }

  function confirmDelivery(job, peer, fromState) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = run("UPDATE targets SET state='sent',reason='',confirmed_at=? WHERE campaign_id=? AND peer=? AND state=?", now(), job.id, peer, fromState)
      if (result.changes && job.interval_seconds !== null) {
        run(`UPDATE campaigns SET cooldown_until=? WHERE id=? AND state IN ('running','paused')
          AND (SELECT count(*) FROM targets WHERE campaign_id=campaigns.id AND state='sent') % ? = 0
          AND EXISTS (SELECT 1 FROM targets WHERE campaign_id=campaigns.id AND state='pending')`,
          now() + batchRestMs, job.id, recipientsPerTurn)
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  function finishIfSettled(job) {
    if (get("SELECT 1 FROM targets WHERE campaign_id=? AND state IN ('pending','sending','uncertain')", job.id)) return
    const state = sentBatchNumbers(job.delivery_round).has(job.batch) ? 'done' : 'stopped'
    run("UPDATE campaigns SET state=?,cooldown_until=0 WHERE id=? AND state IN ('running','paused')", state, job.id)
  }

  async function step(name, job, signal) {
    const operator = get('SELECT * FROM operators WHERE name=?',name)
    if (!operator || operator.next_at > now() || operator.hold) return
    if (!job) return
    const session = sessionFor(name)
    if (!session.isReady()) return
    const target = get("SELECT rowid AS target_id,* FROM targets WHERE campaign_id=? AND state='pending' ORDER BY rowid LIMIT 1",job.id)
    if (!target) { finishIfSettled(job); return }
    if (job.cooldown_until) run('UPDATE campaigns SET cooldown_until=0 WHERE id=?', job.id)
    run("UPDATE targets SET state='sending' WHERE rowid=?",target.target_id)
    const intervalMs = (job.interval_seconds ?? defaultIntervalSeconds) * 1000
    let submitted = false
    try {
      const dialog = await session.prepare(target.peer, JSON.parse(target.profile), target.chat_id)
      const duplicate = get("SELECT peer FROM targets WHERE delivery_round=? AND chat_id=? AND peer<>? AND state IN ('sending','sent','uncertain')",job.delivery_round,dialog.id,target.peer)
      if (duplicate) {
        run("UPDATE targets SET chat_id=?,state='skipped',reason='Повтор контакта' WHERE rowid=?",dialog.id,target.target_id)
        return
      }
      run('UPDATE targets SET chat_id=? WHERE rowid=?',dialog.id,target.target_id)
      if (closing || get('SELECT state FROM campaigns WHERE id=?',job.id).state !== 'running') {
        run("UPDATE targets SET state='pending' WHERE rowid=?",target.target_id)
        return
      }
      submitted = true
      if (job.attachments) {
        await session.sendFirst(dialog, job.text, job.photo, JSON.parse(job.attachments), async () => {
          await delay(intervalMs, undefined, { signal })
          // A card pause takes effect between recipients; global stop also cancels attachment groups.
          if (signal.aborted || get('SELECT state FROM campaigns WHERE id=?',job.id).state === 'stopped') {
            throw inputError('Отправка приостановлена.')
          }
        })
      } else {
        await session.sendFirst(dialog, job.text, job.photo)
      }
      confirmDelivery(job, target.peer, 'sending')
      run('UPDATE operators SET next_at=? WHERE name=?',now()+intervalMs,name)
    } catch (err) {
      recordAccountNotice(name, noticeFromError(err))
      const msg = String(err.message || '')
      const wait = /FLOOD(?:_PREMIUM)?_WAIT[_ ](\d+)|retry after\s+(\d+)/i.exec(msg)
      if (err.sentAttachmentIndexes?.length) {
        run("UPDATE targets SET state='uncertain',reason=? WHERE rowid=?", msg, target.target_id)
        run("UPDATE campaigns SET state='paused' WHERE id=? AND state='running'", job.id)
      } else if (wait || Number(err.code) === 429 || err.retryAfter > 0) {
        const seconds = Math.max(Math.ceil(err.retryAfter || 0), Number(wait?.[1] || wait?.[2] || 0))
        run("UPDATE targets SET state='pending' WHERE rowid=?",target.target_id)
        run('UPDATE operators SET next_at=?,hold=? WHERE name=?',now()+Math.max(10,seconds)*1000,seconds ? '' : 'Telegram временно ограничил отправку.',name)
      } else if (/PEER_FLOOD|USER_RESTRICTED/.test(msg)) {
        run("UPDATE targets SET state='pending' WHERE rowid=?",target.target_id)
        run("UPDATE operators SET hold='Telegram ограничил отправку с этого аккаунта.' WHERE name=?",name)
        run("UPDATE campaigns SET state='paused' WHERE account=? AND state='running'",name)
      } else if (/USER_PRIVACY_RESTRICTED|USER_IS_BLOCKED|USERNAME_NOT_OCCUPIED|INPUT_USER_DEACTIVATED|TEST_CHAT_INVALID/.test(msg+' '+err.code)) {
        run("UPDATE targets SET state='skipped',reason='Адресат недоступен' WHERE rowid=?",target.target_id)
        run('UPDATE operators SET next_at=? WHERE name=?',now()+intervalMs,name)
      } else {
        run('UPDATE targets SET state=?,reason=? WHERE rowid=?',submitted ? 'uncertain' : 'pending',
          submitted ? 'Проверьте, появилось ли сообщение в Telegram.' : 'Не удалось открыть диалог.',target.target_id)
        run("UPDATE campaigns SET state='paused' WHERE id=? AND state='running'",job.id)
      }
    } finally {
      finishIfSettled(job)
      if (job.interval_seconds !== null && submitted) {
        const next = now() + intervalMs
        run('UPDATE queue_clock SET next_at=? WHERE id=1', next)
      }
      if (job.interval_seconds === 0 && !closing) setImmediate(tick)
    }
  }

  function tick() {
    if (closing) return
    // Finish the first pass down the cards even if an upper card's rest expires mid-turn.
    const assigned = all(`SELECT c.* FROM campaigns c JOIN operators o ON o.name=c.account
      WHERE c.interval_seconds IS NOT NULL AND c.state IN ('running','paused')
      ORDER BY c.created, (SELECT count(*) FROM targets t WHERE t.campaign_id=c.id AND t.state='sent') / CAST(? AS INTEGER),
        o.rowid, c.id`, recipientsPerTurn)
    const first = assigned.find(job => job.state === 'running' && job.cooldown_until <= now())
    if (assigned.length && (!first || workers.size || get('SELECT next_at FROM queue_clock WHERE id=1').next_at > now())) return
    for (const {name} of first ? [{name:first.account}] : accounts()) {
      if (workers.has(name)) continue
      const job = first ?? get("SELECT * FROM campaigns WHERE account=? AND state='running' AND interval_seconds IS NULL ORDER BY created,batch LIMIT 1",name)
      if (!job) continue
      const controller = new AbortController()
      const task = step(name, job, controller.signal).finally(() => workers.delete(name))
      workers.set(name, { campaignId: job.id, controller, task })
      void task.catch(() => { if (!closing) run("UPDATE campaigns SET state='paused' WHERE account=? AND state='running'",name) })
    }
    return pendingWorkers()
  }
  function stageBindings(account) {
    return JSON.parse(get('SELECT bindings FROM telegram_stage_bindings WHERE account=?', account)?.bindings ?? '[]')
  }
  function saveStageBindings(account, entries) {
    run('INSERT INTO telegram_stage_bindings(account,bindings) VALUES(?,?) ON CONFLICT(account) DO UPDATE SET bindings=excluded.bindings',
      account, JSON.stringify(entries))
  }
  return { accounts, addAccount, stageBindings, saveStageBindings, identityFor, findAccount, saveIdentity, recordAccountNotice, summary, savedBatches, rememberBatches, profiles, batchMembership, savedDialogs, rememberContact, assign, openBatchChats, startAssigned, enqueue, control, stopAll, tick, chatStatuses, setChatStatus,
    localBatchCopies, recordFirst, startDistribution, stopDistribution, setAutoDistribution, classifyLiveMessage, removedDialogIds, localRemovalCursors, forgetDialog, markOldContact,
    async distributeReplies(legacy) {
      const state = startDistribution(legacy)
      await distribution
      return state.result
    },
    async close() {
      closing = true
      for (const worker of workers.values()) worker.controller.abort()
      controller?.abort()
      await pendingWorkers()
      db.close()
    } }
}
