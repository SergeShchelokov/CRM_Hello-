import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const qaDirectory = join(process.env.LOCALAPPDATA || homedir(), 'SearchBlogers-QA')
const liveOrigin = 'http://127.0.0.1:5186'

export async function readRoster(directory) {
  const rows = JSON.parse(await readFile(join(directory, 'accounts.json'), 'utf8'))
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !/^[\w-]+$/.test(row.account)
    || !Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.name !== 'string' || typeof row.label !== 'string')) {
    throw new Error('Не удалось прочитать список аккаунтов QA.')
  }
  return rows
}

// Only this explicit import reads the public account cards. The running simulator uses the snapshot.
async function importRoster() {
  const response = await fetch(liveOrigin + '/api/telegram-test/workspace', { redirect: 'error' })
  if (!response.ok) throw new Error('Рабочая CRM недоступна.')
  const { accounts } = await response.json()
  if (!Array.isArray(accounts) || !accounts.length) throw new Error('Список аккаунтов пуст.')
  await mkdir(qaDirectory, { recursive: true })
  const rows = []
  for (const entry of accounts) {
    if (!/^[\w-]+$/.test(entry.name)) throw new Error('Некорректный идентификатор аккаунта.')
    const label = entry.label || '@' + entry.name
    const id = entry.profile?.id || Number(entry.name.match(/^tg-(\d+)$/)?.[1])
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Отсутствует идентификатор карточки ' + label)
    let avatarId = 0
    if (entry.profile?.avatarId) {
      const avatar = await fetch(liveOrigin + '/api/telegram-test/media/self/avatar/' + entry.profile.avatarId
        + '?account=' + encodeURIComponent(entry.name), { redirect: 'error' })
      if (avatar.ok && avatar.headers.get('content-type')?.startsWith('image/')) {
        avatarId = entry.profile.avatarId
        await writeFile(join(qaDirectory, 'avatar-' + id + '-' + avatarId + '.jpg'), Buffer.from(await avatar.arrayBuffer()))
      }
    }
    rows.push({ account: entry.name, label, name: entry.profile?.name || label, id, avatarId })
  }
  const path = join(qaDirectory, 'accounts.json')
  const staging = path + '.' + process.pid
  await writeFile(staging, JSON.stringify(rows), { mode: 0o600 })
  await rename(staging, path)
  console.log('Карточек аккаунтов для QA: ' + rows.length)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await importRoster()
