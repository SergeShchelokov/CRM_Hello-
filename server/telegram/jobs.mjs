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
const refillGoal = 40
const recipientsPerTurn = 20
// This describes the recipient in column B. A separate channel in K can coexist with a personal contact.
function isChannel(profile) {
  return /^канал(?:$|\s*[·:—–-])/iu.test(profile.telegramEvidence?.trim() ?? '')
    || /^канал$/iu.test(profile.telegram?.trim() ?? '')
}
function contactUsername(profile) {
  return normalizeUsername(profile.telegram.replace(/^(?:https?:\/\/)?(?:www\.)?t\.me\/([\w]+)\/?$/i,'$1'))
}
function instagramHandle(profile) {
  return (profile.instagram || '').trim().toLowerCase().replace(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\//, '').replace(/^@/, '').split(/[/?#]/)[0]
}
const batchRestMs = 30 * 60_000
const categories = new Set(['interested', 'declined', 'waiting', 'review', 'new'])
export function inputError(message) { return Object.assign(new Error(message), { code: 'TEST_INPUT' }) }

export function openJobs(filename, primary, sessionFor, now = Date.now, sessions = new Map()) {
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
    CREATE TABLE IF NOT EXISTS telegram_delivery_errors(id INTEGER PRIMARY KEY, occurred_at INTEGER NOT NULL,
      account TEXT NOT NULL, campaign_id INTEGER, batch INTEGER NOT NULL, contact_number INTEGER, peer TEXT NOT NULL,
      stage TEXT NOT NULL, method TEXT, code TEXT, message TEXT NOT NULL, retry_after_seconds INTEGER);
    CREATE TABLE IF NOT EXISTS direct_contacts(account TEXT NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(account,user_id));
    CREATE TABLE IF NOT EXISTS contact_history(account TEXT NOT NULL, user_id INTEGER NOT NULL, peer TEXT, instagram TEXT, PRIMARY KEY(account,user_id));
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
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'resume_after')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN resume_after INTEGER NOT NULL DEFAULT 0')
  }
  // A queue keeps its original history policy across restarts and batch handoffs.
  if (!all('PRAGMA table_info(campaigns)').some(column => column.name === 'defer_history')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN defer_history INTEGER NOT NULL DEFAULT 0')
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
  function markedChannel(batch, peer, profile) {
    const source = catalog.get(batch)?.sourceBatch ?? batch
    return isChannel(profile) || catalog.get(source)?.contacts.some(row =>
      isChannel(row) && contactUsername(row) === peer)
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
  let reviewedSpamBadge
  function hasWarning(account, refill = false) {
    const row = accounts().find(item => item.name === account)
    return row?.notice && !(refill && row.notice === 'spam' && row.name === reviewedSpamBadge && !row.hold)
  }
  function recordAccountNotice(account, notice) {
    if (!notice) return
    if (account === reviewedSpamBadge) reviewedSpamBadge = undefined
    if (notice.kind === 'unfrozen' || notice.kind === 'cleared') {
      run('DELETE FROM telegram_account_notices WHERE account=? AND frozen=?', account, Number(notice.kind === 'unfrozen'))
      return
    }
    // Timed waits on ordinary queues use next_at. A restriction without a deadline needs review.
    run("UPDATE campaigns SET state='paused',resume_after=0 WHERE account=? AND (state='running' OR resume_after>0) AND (delivery_round<0 OR ?=0)",
      account, Number(notice.seconds > 0))
    const frozen = notice.kind === 'frozen'
    const expires = notice.seconds > 0 ? now() + notice.seconds * 1000 : 0
    run(`INSERT INTO telegram_account_notices(account,frozen,kind,expires_at) VALUES(?,?,?,?)
      ON CONFLICT(account,frozen) DO UPDATE SET kind=excluded.kind,expires_at=excluded.expires_at`,
      account, Number(frozen), frozen ? 'blocked' : notice.kind, expires)
  }
  function accounts() {
    return all(`SELECT o.name, o.next_at, o.hold, i.label,
      (SELECT max(o.next_at,n.expires_at) FROM telegram_account_notices n
        WHERE n.account=o.name AND n.kind='warning' AND n.expires_at>?) AS waitUntil,
      COALESCE((SELECT n.kind FROM telegram_account_notices n WHERE n.account=o.name AND (n.expires_at=0 OR n.expires_at>?)
       ORDER BY n.frozen DESC LIMIT 1), CASE WHEN o.hold<>'' THEN 'warning' END) AS notice
      FROM operators o LEFT JOIN telegram_identities i ON i.account=o.name ORDER BY o.rowid`, now(), now())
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
  // Chat sends affect the picker only. A saved list can contain rows from several batches.
  function directSentBatches() {
    const rows = all(`SELECT d.profile FROM direct_contacts d JOIN chat_statuses s
      ON s.account=d.account AND s.chat_id=d.user_id
      WHERE d.profile IS NOT NULL AND s.first_id>0`)
    function key(profile) {
      const peer = profile.telegram && contactUsername(profile)
      return peer && profile.batch && profile.number ? [profile.batch, profile.number, peer].join('/') : null
    }
    const confirmed = new Set(rows.map(row => key(JSON.parse(row.profile))).filter(Boolean))
    if (!confirmed.size) return []
    const used = []
    for (const batch of catalog.values()) {
      if (batch.contacts.some(person => confirmed.has(key(person)))) used.push(batch.number)
    }
    return used
  }
  function summary() {
    const jobs = all('SELECT id, batch, account, state, delivery_round AS round, cooldown_until AS cooldownUntil, resume_after AS resumeAfter FROM campaigns ORDER BY created DESC, id DESC')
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
    const rounds = [...new Set(jobs.filter(job => job.round < 0).map(job => job.round))]
    const refills = rounds.map(round => refillSummary(jobs.filter(job => job.round === round)))
    return { dailySent, refill: refills[0], refills, accounts: accounts().map(row => ({ ...row, autoDistribute: autoAccounts.has(row.name) })), jobs,
      sentBatches: [...sent], directSentBatches: directSentBatches(), reservedBatches: [...reservedBatches()], queuedBatches: [...reservedBatches(true)], assignments: assignments(), distribution: distributionState }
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
  // Reservations cover the time between starting a lookup and saving the resolved dialog.
  const openingContacts = new Set()
  function otherAccountContacts(account) {
    const ids = new Set(), peers = new Set(), authors = new Set()
    function add(id, peer, profile) {
      if (id) ids.add(String(id))
      if (peer) peers.add(contactUsername({telegram:peer}))
      if (profile?.telegram) peers.add(contactUsername(profile))
      if (profile?.instagram) authors.add(instagramHandle(profile))
    }
    for (const row of all(`SELECT user_id AS id,profile,NULL AS peer FROM direct_contacts WHERE account<>?
      UNION ALL SELECT chat_id,NULL,NULL FROM chat_statuses WHERE account<>?
        AND (first_id IS NOT NULL OR opted_out=1 OR manual='declined' OR automatic='declined')
      UNION ALL SELECT t.chat_id,t.profile,t.peer FROM targets t JOIN campaigns c ON c.id=t.campaign_id
        WHERE c.account<>? AND (t.state IN ('sent','sending','uncertain')
          OR (t.state='pending' AND c.state IN ('running','paused'))
          OR (t.chat_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM removed_dialogs r
            WHERE r.account=c.account AND r.chat_id=t.chat_id)))`, account, account, account)) {
      add(row.id, row.peer, row.profile && JSON.parse(row.profile))
    }
    for (const row of all('SELECT * FROM contact_history WHERE account<>?',account)) add(row.user_id,row.peer,row)
    // A folder can contain live Telegram chats which aren't in the saved contacts yet.
    for (const [name, session] of sessions) {
      if (name === account) continue
      for (const dialog of session.connectedDialogs()) {
        add(dialog.id)
        for (const username of dialog.usernames ?? []) peers.add(normalizeUsername(username))
      }
    }
    for (const row of openingContacts) if (row.account !== account) add(row.id,row.peer,row.profile)
    peers.delete('')
    authors.delete('')
    return (id, peer, profile) => ids.has(String(id)) || (typeof peer === 'string' && peers.has(normalizeUsername(peer)))
      || (!!profile?.instagram && authors.has(instagramHandle(profile)))
  }
  function checkContact(account, id, peer, profile) {
    if (otherAccountContacts(account)(id,peer,profile)) {
      throw Object.assign(inputError('Диалог уже есть на другом аккаунте CRM.'), { code:'TEST_DUPLICATE_CONTACT' })
    }
  }
  function reserveContact(account, id, peer, profile) {
    if (peer != null && typeof peer !== 'string') throw inputError('Некорректный ник Telegram.')
    const entry = { account, id, peer, profile }
    function beforeAttach(resolvedId) {
      checkContact(account, resolvedId, peer, profile)
      entry.id = resolvedId
    }
    beforeAttach(id)
    openingContacts.add(entry)
    return { beforeAttach, release: () => openingContacts.delete(entry) }
  }
  // Also restores genuine incoming replies. User-initiated opens reserve before calling Telegram.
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
      // Hiding a chat must not erase prior outreach or a refusal from the duplicate check.
      run(`INSERT OR IGNORE INTO contact_history(account,user_id,peer,instagram)
        SELECT s.account,s.chat_id,json_extract(d.profile,'$.telegram'),json_extract(d.profile,'$.instagram')
        FROM chat_statuses s LEFT JOIN direct_contacts d ON d.account=s.account AND d.user_id=s.chat_id
        WHERE s.account=? AND s.chat_id=? AND (s.first_id IS NOT NULL OR s.opted_out=1
          OR s.manual='declined' OR s.automatic='declined')`,account,String(chatId))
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
    const statuses = new Map(all('SELECT chat_id,first_id,automatic,manual FROM chat_statuses WHERE account=?', account)
      .map(row => [row.chat_id, { firstId: row.first_id, automatic: row.first_id ? row.automatic : null, manual: row.manual }]))
    // Local removal clears chat_statuses. A reopened contact can still have prior outreach or a refusal.
    const previous = all(`SELECT user_id FROM direct_contacts WHERE account=? AND user_id IN (
      SELECT user_id FROM contact_history WHERE account=?
      UNION SELECT t.chat_id FROM targets t JOIN campaigns c ON c.id=t.campaign_id
        WHERE c.account=? AND t.state='sent' AND t.chat_id IS NOT NULL
    )`, account, account, account)
    for (const row of previous) {
      const id = String(row.user_id)
      const status = statuses.get(id)
      if (!status?.firstId) statuses.set(id, { automatic: null, manual: null, ...status, previousContact: true })
    }
    return statuses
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
  // A saved sub-batch and its original must stay with the same active queue.
  // A stopped job no longer occupies a card. Keep its delivery restriction until Telegram clears it.
  function reservedBatches(queuedOnly = false) {
    return new Set(all(`WITH busy AS (
      SELECT coalesce(s.source_batch,c.batch) AS number FROM campaigns c
      LEFT JOIN saved_batches s ON s.number=c.batch
      WHERE c.state IN ('running','paused') OR (?=0 AND c.state='stopped'
        AND EXISTS (SELECT 1 FROM targets t WHERE t.campaign_id=c.id AND t.state IN ('pending','uncertain','sending'))
        AND (EXISTS (SELECT 1 FROM operators o WHERE o.name=c.account AND o.hold<>'')
          OR EXISTS (SELECT 1 FROM telegram_account_notices n WHERE n.account=c.account AND (n.expires_at=0 OR n.expires_at>?))))
    ) SELECT number FROM busy UNION SELECT number FROM saved_batches WHERE source_batch IN (SELECT number FROM busy)`, Number(queuedOnly), now()).map(row => row.number))
  }
  function occupied(account) {
    return get("SELECT 1 FROM campaigns WHERE account=? AND state IN ('running','paused')", account)
  }
  function checkAvailable(account, batch) {
    if (reservedBatches().has(batch)) throw inputError('Пачка занята другой очередью или заблокирована ограничением Telegram.')
    if (occupied(account)) throw inputError('У аккаунта уже есть пачка в очереди.')
    if (hasWarning(account)) throw inputError('Проверьте предупреждение Telegram перед назначением.')
  }
  function assign(account, batch, previous, previousOwner) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = get('SELECT batch FROM batch_assignments WHERE account=?', account)?.batch ?? null
      if (current !== previous) throw inputError('Назначение уже изменилось. Откройте выбор пачки снова.')
      if (!get('SELECT 1 FROM operators WHERE name=?', account)) throw inputError('Аккаунт не найден.')
      if (batch !== null && (!Number.isSafeInteger(batch) || (batch < 35 && !get('SELECT 1 FROM saved_batches WHERE number=?', batch)))) throw inputError('Выберите пачку начиная с №35.')
      if (batch !== null) checkAvailable(account, batch)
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
  function recordDeliveryError(account, campaignId, batch, profile, peer, stage, error) {
    // A partial album failure wraps the original Telegram error for the UI.
    const cause = error.cause ?? error
    run(`INSERT INTO telegram_delivery_errors
      (occurred_at,account,campaign_id,batch,contact_number,peer,stage,method,code,message,retry_after_seconds)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, now(), account, campaignId, batch, profile?.number ?? null, peer,
      cause.confirmation ? 'confirmation' : stage, cause.telegramMethod ?? null,
      cause.code == null ? null : String(cause.code), String(cause.message ?? cause),
      noticeFromError(cause)?.seconds ?? cause.retryAfter ?? null)
  }
  async function openBatchChats(account, number, catalog) {
    // Starting a campaign consumes its assignment. A paused campaign still owns its batch.
    const assigned = get('SELECT batch FROM batch_assignments WHERE account=?', account)
    if (assigned?.batch !== number && !get("SELECT 1 FROM campaigns WHERE account=? AND batch=? AND state='paused'", account, number)) {
      throw inputError('Назначение изменилось. Откройте меню аккаунта снова.')
    }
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
    const dialogs = session.connectedDialogs()
    const connected = new Set(dialogs.map(dialog => dialog.id))
    const byName = new Map(dialogs.flatMap(dialog => (dialog.usernames ?? []).map(name => [normalizeUsername(name), dialog.id])))
    const seen = new Set()
    const chatIds = new Set()
    const drafts = []
    let restricted = hasWarning(account)
    let unavailable = 0
    let duplicates = 0
    const taken = otherAccountContacts(account)
    for (const profile of batch.contacts) {
      const peer = profile.telegram && contactUsername(profile)
      const channel = !!markedChannel(number, peer, profile)
      // A PDF may contain an alternative handle beside a channel. Keep it local for review only.
      if (!peer || (channel && !(profile.pdfSource && profile.pdfStatus))) { unavailable++; continue }
      if (seen.has(peer) || ownNames.has(peer)) continue
      seen.add(peer)
      const existing = saved.get(peer)
      const savedId = batchChatIds.get(peer) ?? existing?.chatId
      if (taken(savedId ?? byName.get(peer), peer, profile)) { duplicates++; continue }
      if (restricted || channel) {
        const id = savedId ?? byName.get(peer)
        if (!channel && connected.has(id) && !reopenIds.has(id)) chatIds.add(String(id))
        else drafts.push({ peer, channel })
        continue
      }
      if (existing?.profile.batch === number && existing.chatId === savedId && connected.has(savedId) && !reopenIds.has(savedId)) {
        chatIds.add(String(savedId))
        continue
      }
      let dialog, reservation
      try {
        reservation = reserveContact(account, savedId, peer, profile)
        dialog = await session.prepare(peer, profile, savedId, reopenIds, { beforeAttach: reservation.beforeAttach })
        reservation.beforeAttach(dialog.id)
      }
      catch (error) {
        if (error.code === 'TEST_DUPLICATE_CONTACT') { duplicates++; continue }
        recordDeliveryError(account, null, number, profile, peer, 'open_batch', error)
        const notice = noticeFromError(error)
        if (notice) {
          recordAccountNotice(account, notice)
          restricted = true
          drafts.push({ peer, channel })
          continue
        }
        if (!isMissingChat(error) && error.code !== 'TEST_CHAT_INVALID' && error.code !== 'TEST_CHAT_NOT_FOUND') throw error
        unavailable++
        continue
      } finally { reservation?.release() }
      const savedContact = run(`INSERT INTO direct_contacts(account,user_id,profile)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM removed_dialogs WHERE account=? AND chat_id=?)
        ON CONFLICT(account,user_id) DO UPDATE SET profile=excluded.profile`,
        account, dialog.id, JSON.stringify(profile), account, dialog.id)
      if (savedContact.changes) chatIds.add(String(dialog.id))
      else unavailable++
    }
    return { chatIds: [...chatIds], unavailable, ...(duplicates && { duplicates }), ...(drafts.length && { drafts }) }
  }
  function contactIndex(rows) {
    const peers = new Set()
    const authors = new Set()
    for (const row of rows) {
      peers.add(row.peer.toLowerCase())
      const author = instagramHandle(JSON.parse(row.profile))
      if (author) authors.add(author)
    }
    return (peer, profile) => peers.has(peer.toLowerCase()) || authors.has(instagramHandle(profile))
  }
  // Only the current batch of each run is reserved. Future rows are still unclaimed.
  function claimedRefillRows(exceptRound = 0) {
    const reserved = reservedBatches()
    return all(`SELECT c.batch,c.delivery_round FROM campaigns c WHERE c.delivery_round<0 AND c.delivery_round<>?
      AND c.id IN (SELECT max(id) FROM campaigns WHERE delivery_round<0 GROUP BY delivery_round)`, exceptRound)
      .filter(row => reserved.has(row.batch))
      .flatMap(row => all('SELECT peer,profile FROM refill_pool WHERE run_id=? AND batch=?', -row.delivery_round, row.batch))
  }
  function manualExclusions(repeat) {
    const rows = all(`SELECT t.peer,t.profile FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE t.state IN ('sending','uncertain')
        OR (c.state IN ('running','paused') AND t.state IN ('pending','sent'))
        OR (t.state='sent' AND (?=0 OR t.delivery_round<0))`, Number(Boolean(repeat)))
    return contactIndex(rows.concat(claimedRefillRows()))
  }
  function addCampaign(account, batch, text, photo, seconds, created = now(), attachments = null) {
    if (!get('SELECT 1 FROM operators WHERE name=?', account)) throw inputError('Выберите подключённый аккаунт.')
    checkAvailable(account, batch.number)
    const senderNames = new Set([account, ...JSON.parse(identityFor(account)?.usernames ?? '[]')])
    const previous = get('SELECT id, account, state, delivery_round FROM campaigns WHERE delivery_round>=0 AND batch=? ORDER BY id DESC LIMIT 1', batch.number)
    rememberBatches([batch])
    const repeat = previous && sentBatchNumbers(previous.delivery_round).has(batch.number)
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
    run('UPDATE campaigns SET delivery_round=?,defer_history=? WHERE id=?', round, Number(round === 0), campaignId)
    const excluded = manualExclusions(repeat || round > 0)
    const taken = otherAccountContacts(account)
    let duplicates = 0
    let count = 0
    for (const profile of batch.contacts) {
      const peer = normalizeUsername(profile.telegram)
      if (!peer || senderNames.has(peer)) continue
      if (taken(null,peer,profile)) { duplicates++; continue }
      if (excluded(peer, profile)) continue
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
    if (!count && duplicates) throw inputError('Контакты уже есть на другом аккаунте CRM. Нет новых получателей.')
    if (!count) throw inputError('В пачке №' + batch.number + ' нет новых получателей с личным Telegram.')
  }
  function enqueue(account, batch, text, photo) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (get('SELECT 1 FROM batch_assignments WHERE batch=? OR account=?', batch.number, account)) throw inputError('Пачка или аккаунт уже назначены.')
      addCampaign(account, batch, text, photo, null)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function startAssigned(expected, catalog, text, photo, seconds, attachments = null) {
    if (![0,1,2,3].includes(seconds)) throw inputError('Выберите интервал отправки.')
    db.exec('BEGIN IMMEDIATE')
    try {
      const reserved = reservedBatches()
      const rows = assignments().filter(row => !reserved.has(row.batch) && !occupied(row.account)
        && !hasWarning(row.account) && sessionFor(row.account).isReady())
      if (!rows.length || !Array.isArray(expected) || rows.length !== expected.length ||
          rows.some((row,i) => row.account !== expected[i]?.account || row.batch !== expected[i]?.batch)) {
        throw inputError('Список назначений изменился. Проверьте очередь.')
      }
      const created = now()
      for (const row of rows) {
        const batch = catalog.find(item => item.number === row.batch)
        if (!batch) throw inputError('Пачка №' + row.batch + ' отсутствует в каталоге.')
        addCampaign(row.account, batch, text, photo, seconds, created, attachments)
        run('DELETE FROM batch_assignments WHERE account=? AND batch=?', row.account, row.batch)
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function refillAccounts(account, afterWait = false) {
    if (afterWait && account === undefined) return []
    const ready = accounts().filter(row => (account === undefined || row.name === account) && row.name !== 'izumrudov' && row.label?.toLowerCase() !== '@izumrudov'
      && !JSON.parse(identityFor(row.name)?.usernames ?? '[]').includes('izumrudov') && sessionFor(row.name).isReady())
    if (account !== undefined) {
      const row = ready[0]
      // A timed reservation can only create a paused job. Live starts still require full availability.
      if (!row || row.hold || occupied(account) || workers.has(account)
          || (afterWait ? row.notice !== 'warning' || !(row.waitUntil > now()) : row.notice || row.next_at > now())
          || get('SELECT 1 FROM batch_assignments WHERE account=?',account)
          || get("SELECT 1 FROM campaigns c JOIN targets t ON t.campaign_id=c.id WHERE c.account=? AND t.state IN ('uncertain','sending')",account)) return []
      return [row.name]
    }
    const first = ready.findIndex(row => row.name === 'skolkovo_tmd' || row.label?.toLowerCase() === '@skolkovo_tmd')
    if (first < 0) return []
    return [ready[first], ...ready.filter((_, i) => i !== first)].map(row => row.name)
  }

  function refillSummary(jobs) {
    const last = jobs.find(job => job.round < 0)
    if (!last) return
    const plan = get('SELECT accounts FROM refill_runs WHERE id=?', -last.round)
    const accounts = JSON.parse(plan.accounts).map(account => {
      const parts = jobs.filter(job => job.round === last.round && job.account === account)
      return { account, sent: parts.reduce((n, job) => n + job.sent, 0),
        skipped: parts.reduce((n, job) => n + job.skipped, 0), lastSent: parts.find(job => job.lastSent)?.lastSent ?? '' }
    })
    const state = last.state === 'done' && accounts.some(row => row.sent < refillGoal) ? 'exhausted' : last.state
    return { accounts, state, goal: refillGoal, batch: last.batch, id: -last.round, reportIssue }
  }

  function startRefill(expected, catalog, startBatch, text, attachments = null, options = {}) {
    if (!Number.isSafeInteger(startBatch) || startBatch < 35) throw inputError('Выберите начальную пачку.')
    const single = options.account !== undefined
    const afterWait = options.afterWait === true
    const roster = refillAccounts(options.account, afterWait)
    if (single && !roster.length) throw inputError('Аккаунт недоступен, занят или требует проверки Telegram.')
    if (!roster.length || !Array.isArray(expected) || roster.length !== expected.length ||
        roster.some((name, i) => expected[i] !== name)) throw inputError('Проверьте подключение @skolkovo_tmd и список аккаунтов.')
    const sources = catalog.filter(b => !b.name && !b.sourceBatch && b.number >= startBatch).sort((a,b) => a.number - b.number)
    if (sources[0]?.number !== startBatch) throw inputError('Начальная пачка отсутствует в таблице.')
    if (!text.trim() && !attachments?.files?.length) throw inputError('Пустой быстрый ответ.')
    db.exec('BEGIN IMMEDIATE')
    try {
      const reserved = reservedBatches()
      for (const row of all('SELECT coalesce(s.source_batch,a.batch) AS batch FROM batch_assignments a LEFT JOIN saved_batches s ON s.number=a.batch')) {
        reserved.add(row.batch)
      }
      // A deferred scan starts at the requested number and excludes every reserved batch below.
      if (single && reserved.has(startBatch) && !afterWait) throw inputError('Начальная пачка занята. Выберите свободную пачку.')
      if (!single && (workers.size || assignments().length || get("SELECT 1 FROM campaigns WHERE state IN ('running','paused')"))) {
        throw inputError('Завершите текущую очередь и снимите назначения пачек перед добором.')
      }
      // A negative delivery round identifies one shared first-contact run across all its batch segments.
      db.exec(`CREATE TABLE IF NOT EXISTS refill_runs(id INTEGER PRIMARY KEY, accounts TEXT NOT NULL, notify_self INTEGER NOT NULL, notified TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS refill_pool(run_id INTEGER NOT NULL, position INTEGER NOT NULL, batch INTEGER NOT NULL,
          peer TEXT NOT NULL, profile TEXT NOT NULL, PRIMARY KEY(run_id,position));`)
      if (options.notifySelf && !sessionFor('izumrudov').isReady()) throw inputError('Подключите @izumrudov для отчётов.')
      if (!single) reviewedSpamBadge = options.knownWarning === '@pr_skolkovo' ? accounts().find(row =>
        row.label === options.knownWarning && row.notice === 'spam' && !row.hold && row.next_at <= now())?.name : undefined
      const id = run('INSERT INTO refill_runs(accounts,notify_self) VALUES (?,?)', JSON.stringify(roster), Number(options.notifySelf === true)).lastInsertRowid
      const peers = new Set(accounts().map(row => row.name))
      for (const row of all('SELECT usernames FROM telegram_identities')) for (const handle of JSON.parse(row.usernames)) peers.add(handle)
      const authors = new Set()
      for (const row of all(`SELECT peer,profile FROM targets WHERE state IN ('sent','uncertain','sending') OR chat_id IN
          (SELECT chat_id FROM targets WHERE state IN ('sent','uncertain','sending') AND chat_id IS NOT NULL)`)) {
        peers.add(row.peer.toLowerCase())
        authors.add(instagramHandle(JSON.parse(row.profile)))
      }
      // An earlier failure without a precise cause is for review, never an automatic retry.
      if (single) {
        for (const row of all("SELECT peer,profile FROM targets WHERE state IN ('skipped','pending')").concat(claimedRefillRows())) {
          peers.add(row.peer.toLowerCase())
          authors.add(instagramHandle(JSON.parse(row.profile)))
        }
      }
      const insert = db.prepare('INSERT INTO refill_pool VALUES(?,?,?,?,?)')
      let position = 0
      for (const batch of sources) {
        if (reserved.has(batch.number)) continue
        for (const contact of batch.contacts) {
          const peer = contactUsername(contact)
          const author = instagramHandle(contact)
          if (!peer || peers.has(peer) || (author && authors.has(author))) continue
          peers.add(peer)
          if (author && !isChannel(contact)) authors.add(author)
          insert.run(id, ++position, batch.number, peer, JSON.stringify({ ...contact, batch: batch.number }))
        }
      }
      if (!position) throw inputError('В выбранных пачках нет новых получателей.')
      advanceRefill({ delivery_round: -id, defer_history: 1, text, attachments: attachments ? JSON.stringify(attachments) : null,
        state: afterWait ? 'paused' : 'running', created: now(), account: roster[0], cooldown_until: 0 })
      if (afterWait) {
        const pending = get('SELECT batch,id FROM campaigns WHERE delivery_round=?', -id)
        if (!pending) throw inputError('Нет свободных адресатов.')
        control(pending.batch, 'schedule', undefined, pending.id)
      }
      db.exec('COMMIT')
      return id
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  function refillSent(job) {
    return get(`SELECT count(*) AS sent FROM targets t JOIN campaigns c ON c.id=t.campaign_id
      WHERE c.delivery_round=? AND c.account=? AND t.state='sent'`, job.delivery_round, job.account).sent
  }

  // Called inside the transaction settling the last recipient. Only one target can be pending per run.
  function advanceRefill(job) {
    const id = -job.delivery_round
    const current = job.id ? get('SELECT state,cooldown_until FROM campaigns WHERE id=?', job.id) : job
    if (current.state !== 'running' && current.state !== 'paused') return
    if (job.id && current.state === 'paused' && hasWarning(job.account, true)) return
    // Never consume a manual assignment or retry a batch claimed since this run started.
    const manual = all(`SELECT coalesce(s.source_batch,m.batch) AS batch, m.id FROM (
      SELECT batch, NULL AS id FROM batch_assignments UNION ALL
      SELECT batch,id FROM campaigns WHERE delivery_round>=0
        AND id>(SELECT min(id) FROM campaigns WHERE delivery_round=?)
    ) m LEFT JOIN saved_batches s ON s.number=m.batch`, job.delivery_round)
    // Recheck concurrent claims on every handoff, inside the same write transaction.
    const claimed = reservedBatches()
    if (job.id) claimed.delete(job.batch)
    for (const row of manual) claimed.add(row.batch)
    const other = all(`SELECT t.peer,t.profile FROM targets t WHERE t.delivery_round<0 AND t.delivery_round<>?
      AND (t.campaign_id > (SELECT min(id) FROM campaigns WHERE delivery_round=?)
        OR t.campaign_id IN (SELECT id FROM campaigns WHERE state IN ('running','paused')))`, job.delivery_round,job.delivery_round)
    const excluded = contactIndex(other.concat(claimedRefillRows(job.delivery_round),manual.flatMap(row => row.id
      ? all("SELECT peer,profile FROM targets WHERE campaign_id=? AND state<>'skipped'", row.id) : [])))
    let next
    for (const row of db.prepare('SELECT * FROM refill_pool WHERE run_id=? ORDER BY position').iterate(id)) {
      if (!claimed.has(row.batch) && !excluded(row.peer, JSON.parse(row.profile))) { next = row; break }
    }
    let account = job.account
    if (job.id && refillSent(job) >= refillGoal) {
      const roster = JSON.parse(get('SELECT accounts FROM refill_runs WHERE id=?', id).accounts)
      account = roster[roster.indexOf(account) + 1]
      if (account && next && (occupied(account) || get('SELECT 1 FROM batch_assignments WHERE account=?', account))) {
        run("UPDATE campaigns SET state='paused' WHERE id=?", job.id)
        return
      }
    }
    let campaignId = job.id
    if (!account || !next || account !== job.account || next.batch !== job.batch) {
      if (job.id) run("UPDATE campaigns SET state='done',cooldown_until=0 WHERE id=?", job.id)
      if (!account || !next) {
        run('DELETE FROM refill_pool WHERE run_id=?', id)
        return
      }
      const paused = current.state === 'paused' || hasWarning(account, true)
      campaignId = run(`INSERT INTO campaigns(batch,account,text,photo,state,created,interval_seconds,attachments,delivery_round,cooldown_until,defer_history)
        VALUES (?,?,?,'',?,?,3,?,?,?,?)`, next.batch, account, job.text, paused ? 'paused' : 'running', job.created,
        job.attachments, job.delivery_round, account === job.account ? current.cooldown_until : 0, job.defer_history).lastInsertRowid
    }
    run("INSERT INTO targets(campaign_id,peer,profile,state,delivery_round) VALUES(?,?,?,'pending',?)",
      campaignId, next.peer, next.profile, job.delivery_round)
    run('DELETE FROM refill_pool WHERE run_id=? AND position=?', id, next.position)
  }

  // Only an explicitly scheduled, single-account refill may wake up. Never switch senders.
  function canContinueRefill(job) {
    if (job.delivery_round >= 0 || job.state !== 'paused' || workers.has(job.account)) return false
    const plan = get('SELECT accounts FROM refill_runs WHERE id=?', -job.delivery_round)
    return plan?.accounts === JSON.stringify([job.account]) && refillSent(job) < refillGoal &&
      get("SELECT 1 FROM targets WHERE campaign_id=? AND state='pending'", job.id) &&
      !get(`SELECT 1 FROM targets t JOIN campaigns c ON c.id=t.campaign_id
        WHERE c.account=? AND t.state IN ('uncertain','sending')`, job.account)
  }

  function continueAfterWait(time) {
    for (const job of all("SELECT * FROM campaigns WHERE state='paused' AND resume_after>0 AND resume_after<=?", time)) {
      const operator = accounts().find(row => row.name === job.account)
      if (!operator || operator.notice || operator.hold || operator.next_at > time ||
          !canContinueRefill(job) || !sessionFor(job.account).isReady()) continue
      run("UPDATE campaigns SET state='running',resume_after=0 WHERE id=? AND state='paused' AND resume_after=?",
        job.id, job.resume_after)
    }
  }

  function control(batch, action, peer, campaignId) {
    const job = get('SELECT * FROM campaigns WHERE batch=? ORDER BY id DESC LIMIT 1', batch)
    if (campaignId !== undefined && job?.id !== campaignId) throw inputError('Список пачек изменился. Обновите карточку.')
    if (action === 'scheduleRefill') {
      // Reuse the approved draft, never the stopped roster, cursor or already attempted contacts.
      if (!job || campaignId !== job.id || job.state !== 'stopped' || job.delivery_round >= 0 ||
          job.interval_seconds !== 3 || refillSent(job) !== 0) throw inputError('Проверьте остановленную очередь.')
      return startRefill([job.account], [...catalog.values()], job.batch, job.text,
        job.attachments ? JSON.parse(job.attachments) : null, { account: job.account, afterWait: true })
    }
    if (action === 'stop' && job?.state === 'stopped') return
    if (!job || !['running','paused'].includes(job.state)) throw inputError('Активная пачка не найдена.')
    if (action === 'schedule') {
      const operator = accounts().find(row => row.name === job.account)
      if (campaignId !== job.id || !operator?.waitUntil || operator.notice !== 'warning' ||
          operator.hold || !canContinueRefill(job)) throw inputError('Эту очередь нельзя продолжить автоматически.')
      run('UPDATE campaigns SET resume_after=? WHERE id=?', operator.waitUntil, job.id)
    } else if (action === 'stop') {
      run("UPDATE campaigns SET state='stopped',cooldown_until=0,resume_after=0 WHERE id=?", job.id)
      const worker = workers.get(job.account)
      if (worker?.campaignId === job.id) worker.controller.abort()
    } else if (action === 'pause') run("UPDATE campaigns SET state='paused',resume_after=0 WHERE id=?",job.id)
    else if (action === 'resume') {
      if (get("SELECT 1 FROM targets WHERE campaign_id=? AND state='uncertain'",job.id)) throw inputError('Сначала проверьте результат незавершённой отправки.')
      if (hasWarning(job.account, job.delivery_round < 0) && get(`SELECT 1 FROM telegram_account_notices
        WHERE account=? AND (expires_at=0 OR expires_at>?)`, job.account, now())) {
        throw inputError('Проверьте предупреждение Telegram перед продолжением.')
      }
      run("UPDATE operators SET hold='' WHERE name=?",job.account)
      run("UPDATE campaigns SET state='running',resume_after=0 WHERE id=?",job.id)
    } else if (action === 'skip' || action === 'sent') {
      if (action === 'sent') confirmDelivery(job, peer, 'uncertain')
      else run("UPDATE targets SET state='skipped',reason='' WHERE campaign_id=? AND peer=? AND state='uncertain'", job.id, peer)
      if (job.interval_seconds !== null) finishIfSettled(job)
    } else throw inputError('Неизвестное действие.')
  }

  function stopAll(campaignIds, expectedAssignments, { pauseOnly = false } = {}) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const active = all("SELECT id FROM campaigns WHERE state IN ('running','paused')")
      // A confirmation from an older tab must not cancel a newly started queue.
      if (!Array.isArray(campaignIds) || active.some(job => !campaignIds.includes(job.id)) ||
          !Array.isArray(expectedAssignments) || assignments().some(row =>
            !expectedAssignments.some(item => item?.account === row.account && item.batch === row.batch))) {
        throw inputError('Очередь изменилась. Откройте подтверждение ещё раз.')
      }
      if (pauseOnly) {
        run("UPDATE campaigns SET state='paused',resume_after=0 WHERE state='running' OR resume_after>0")
      } else {
        run("UPDATE campaigns SET state='stopped',cooldown_until=0,resume_after=0 WHERE state IN ('running','paused')")
        run('DELETE FROM batch_assignments')
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    if (!pauseOnly) for (const worker of workers.values()) worker.controller.abort()
  }

  function confirmDelivery(job, peer, fromState) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = run("UPDATE targets SET state='sent',reason='',confirmed_at=? WHERE campaign_id=? AND peer=? AND state=?", now(), job.id, peer, fromState)
      if (result.changes && job.delivery_round < 0) {
        if (refillSent(job) === recipientsPerTurn) {
          run("UPDATE campaigns SET cooldown_until=? WHERE id=? AND state IN ('running','paused')", now() + batchRestMs, job.id)
        }
      } else if (result.changes && job.interval_seconds !== null) {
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
    if (job.delivery_round < 0) {
      db.exec('BEGIN IMMEDIATE')
      try {
        advanceRefill(job)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
      return
    }
    const state = sentBatchNumbers(job.delivery_round).has(job.batch) ? 'done' : 'stopped'
    run("UPDATE campaigns SET state=?,cooldown_until=0 WHERE id=? AND state IN ('running','paused')", state, job.id)
  }

  async function step(name, job, signal) {
    const operator = get('SELECT * FROM operators WHERE name=?',name)
    if (!operator || operator.next_at > now() || operator.hold) return
    if (hasWarning(name, job.delivery_round < 0)) {
      run("UPDATE campaigns SET state='paused' WHERE id=?", job.id)
      return
    }
    const target = get("SELECT rowid AS target_id,* FROM targets WHERE campaign_id=? AND state='pending' ORDER BY rowid LIMIT 1",job.id)
    if (!target) { finishIfSettled(job); return }
    // Keep the skip in the campaign report. This also covers saved queues on their next normal tick.
    const profile = JSON.parse(target.profile)
    if (markedChannel(job.batch, target.peer, profile)) {
      run("UPDATE targets SET state='skipped',reason='Канал по таблице' WHERE rowid=?", target.target_id)
      finishIfSettled(job)
      return
    }
    const session = sessionFor(name)
    if (!session.isReady()) return
    if (job.cooldown_until) run('UPDATE campaigns SET cooldown_until=0 WHERE id=?', job.id)
    run("UPDATE targets SET state='sending' WHERE rowid=?",target.target_id)
    const intervalMs = (job.interval_seconds ?? defaultIntervalSeconds) * 1000
    let submitted = false
    let reservation
    try {
      const deferHistory = !!job.defer_history
      // Another queue may have contacted this author since this row was selected.
      if (deferHistory && contactIndex(all(`SELECT peer,profile FROM targets
          WHERE rowid<>? AND state IN ('sent','sending','uncertain')`, target.target_id))(target.peer, profile)) {
        run("UPDATE targets SET state='skipped',reason='Повтор контакта' WHERE rowid=?", target.target_id)
        return
      }
      reservation = reserveContact(name, target.chat_id, target.peer, profile)
      const dialog = await session.prepare(target.peer, profile, target.chat_id, undefined, { deferHistory, beforeAttach: reservation.beforeAttach })
      reservation.beforeAttach(dialog.id)
      const duplicate = get(`SELECT 1 FROM targets t JOIN campaigns c ON c.id=t.campaign_id
        WHERE t.chat_id=? AND t.rowid<>? AND (t.state IN ('sending','uncertain')
          OR (t.state='pending' AND c.state IN ('running','paused') AND c.id<?)
          OR (t.state='sent' AND (?<=0 OR t.delivery_round=? OR c.state IN ('running','paused') OR t.delivery_round<0)))`,
        dialog.id,target.target_id,job.id,job.delivery_round,job.delivery_round)
      const contacted = (job.delivery_round < 0 || deferHistory) && (
        dialog.snapshot?.().messages.some(message => message.outgoing) ||
        get("SELECT 1 FROM chat_statuses WHERE chat_id=? AND (first_id IS NOT NULL OR opted_out=1 OR manual='declined' OR automatic='declined')",String(dialog.id)) ||
        get('SELECT 1 FROM telegram_identities WHERE user_id=?',dialog.id))
      if (duplicate || contacted) {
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
      if (!submitted && err.code === 'TEST_DUPLICATE_CONTACT') {
        run("UPDATE targets SET state='skipped',reason='Повтор контакта' WHERE rowid=?", target.target_id)
        return
      }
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
      } else if ((job.delivery_round < 0 && !submitted && (isMissingChat(err) || err.code === 'TEST_CHAT_NOT_FOUND')) ||
          /USER_PRIVACY_RESTRICTED|USER_IS_BLOCKED|USERNAME_NOT_OCCUPIED|INPUT_USER_DEACTIVATED|TEST_CHAT_INVALID/.test(msg+' '+err.code)) {
        run("UPDATE targets SET state='skipped',reason='Адресат недоступен' WHERE rowid=?",target.target_id)
        run('UPDATE operators SET next_at=? WHERE name=?',now()+intervalMs,name)
      } else {
        run('UPDATE targets SET state=?,reason=? WHERE rowid=?',submitted ? 'uncertain' : 'pending',
          submitted ? 'Проверьте, появилось ли сообщение в Telegram.' : 'Не удалось открыть диалог.',target.target_id)
        run("UPDATE campaigns SET state='paused' WHERE id=? AND state='running'",job.id)
      }
      recordDeliveryError(name, job.id, job.batch, profile, target.peer, submitted ? 'send' : 'prepare', err)
    } finally {
      reservation?.release()
      finishIfSettled(job)
      if (job.interval_seconds !== null && (submitted || job.delivery_round < 0)) {
        const next = now() + intervalMs
        run('UPDATE queue_clock SET next_at=? WHERE id=1', next)
      }
      if (job.interval_seconds === 0 && !closing) setImmediate(tick)
    }
  }

  let reporting = false
  let reportIssue = ''
  async function notifyProgress() {
    if (reporting || closing) return
    for (const last of all(`SELECT * FROM campaigns WHERE id IN
      (SELECT max(id) FROM campaigns WHERE delivery_round<0 GROUP BY delivery_round) ORDER BY id DESC`)) {
      await notifyRun(last)
      if (closing) return
    }
  }
  async function notifyRun(last) {
    const id = -last.delivery_round
    const plan = get('SELECT notify_self,notified FROM refill_runs WHERE id=?', id)
    if (!plan?.notify_self) return
    const sent = refillSent(last)
    const cooling = last.cooldown_until > now()
    const phase = last.state === 'running' ? (cooling ? 'rest' : 'progress') : last.state
    const key = [last.account, phase, Math.floor(sent / recipientsPerTurn)].join('/')
    if (plan.notified === key) return
    const self = sessionFor('izumrudov')
    if (!self?.isReady() || !self.sendSavedNote) return
    const { refills, accounts: operators, jobs } = summary()
    const refill = refills.find(row => row.id === id)
    const handle = name => operators.find(row => row.name === name)?.label ?? '@' + name
    const current = refill.accounts.findIndex(row => row.account === last.account)
    const previous = refill.accounts[current - 1]
    const total = refill.accounts.reduce((n, row) => n + row.sent, 0)
    const lines = ['HELLO CRM · «Первое самое» · ' + total + ' из ' + refill.accounts.length * refillGoal]
    if (!plan.notified) lines.push('Очередь запущена. Интервал 3 с.')
    if (previous && !plan.notified.startsWith(last.account + '/')) lines.push(handle(previous.account) + ' завершил отправку · 40 из 40.')
    lines.push(handle(last.account) + ' · ' + sent + ' из 40 · пачка №' + last.batch)
    if (phase === 'rest') lines.push('Пауза до ' + new Date(last.cooldown_until).toLocaleTimeString('ru-RU', { timeZone: 'Asia/Yekaterinburg' }) + ' по Екатеринбургу.')
    if (phase === 'paused') {
      const uncertain = jobs.find(job => job.id === last.id)?.uncertain[0]
      const pending = get("SELECT peer,reason FROM targets WHERE campaign_id=? AND state='pending'", last.id)
      const operator = operators.find(row => row.name === last.account)
      lines.push('Очередь на паузе. ' + (uncertain ? 'Нужно проверить результат для @' + uncertain.peer :
        operator?.hold || (operator?.notice ? 'Проверьте предупреждение Telegram.' :
          pending?.reason ? '@' + pending.peer + ' · ' + pending.reason : 'Для продолжения нужно решение в CRM.')))
    }
    if (phase === 'done') lines.push(refill.state === 'exhausted' ? 'Проверенные пачки закончились. Осталось до цели ' + (refill.accounts.length * refillGoal - total) + '.' : 'Все аккаунты завершили отправку.')
    if (phase === 'stopped') lines.push('Очередь остановлена.')
    // A lost acknowledgement must not cause an endless series of duplicate notifications.
    run('UPDATE refill_runs SET notified=? WHERE id=?',key,id)
    reporting = true
    try {
      await self.sendSavedNote(lines.join('\n'))
      reportIssue = ''
    } catch { reportIssue = 'Не удалось подтвердить отчёт в Избранном @izumrudov.' }
    finally { reporting = false }
  }

  function tick() {
    if (closing) return
    void notifyProgress().catch(() => { reportIssue = 'Не удалось подготовить отчёт об отправке.' })
    // Finish the first pass down the cards even if an upper card's rest expires mid-turn.
    const time = now()
    if (get('SELECT next_at FROM queue_clock WHERE id=1').next_at > time) return
    continueAfterWait(time)
    const first = all(`SELECT c.* FROM campaigns c JOIN operators o ON o.name=c.account
      WHERE c.interval_seconds IS NOT NULL AND c.state='running' AND c.cooldown_until<=? AND o.next_at<=? AND o.hold=''
      ORDER BY c.created, (SELECT count(*) FROM targets t WHERE t.campaign_id=c.id AND t.state='sent') / CAST(? AS INTEGER),
        o.rowid, c.id`, time, time, recipientsPerTurn).find(job => sessionFor(job.account).isReady())
    if (first && workers.size) return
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
  return { accounts, addAccount, stageBindings, saveStageBindings, identityFor, findAccount, saveIdentity, recordAccountNotice, summary, savedBatches, rememberBatches, profiles, batchMembership, savedDialogs, rememberContact, checkContact, reserveContact, assign, openBatchChats, startAssigned, startRefill, refillAccounts, enqueue, control, stopAll, tick, chatStatuses, setChatStatus,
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
