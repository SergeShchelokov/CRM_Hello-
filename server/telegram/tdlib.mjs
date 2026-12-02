import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getTdjson } from 'prebuilt-tdlib'
import { configure, createClient } from 'tdl'
import { normalizeUsername } from './conversation.mjs'

const configured = Symbol.for('searchblogers.tdlib.configured')

export function readTelegramSettings(env) {
  const account = normalizeUsername(env.CRM_TELEGRAM_ACCOUNT)
  const recipient = normalizeUsername(env.CRM_TELEGRAM_TEST_PEER)
  const apiId = Number(env.CRM_TELEGRAM_API_ID)
  const apiHash = env.CRM_TELEGRAM_API_HASH ?? ''
  const ready = Boolean(account && (!env.CRM_TELEGRAM_TEST_PEER || recipient)
    && Number.isInteger(apiId) && apiId > 0 && apiId <= 2_147_483_647 && /^[a-f0-9]{32}$/i.test(apiHash))
  return { account, recipient, apiId, apiHash, ready }
}

async function databaseKey(directory) {
  const file = join(directory, 'database.key')
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const key = randomBytes(32).toString('base64')
  try {
    await writeFile(file, key, { flag: 'wx', mode: 0o600 })
    return key
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    return readFile(file, 'utf8')
  }
}

export async function createLocalClient(settings) {
  const directory = join(process.env.LOCALAPPDATA || homedir(), 'SearchBlogers', 'TelegramTest', settings.account)
  const uploads = join(directory, 'uploads')
  await mkdir(uploads, { recursive: true, mode: 0o700 })
  const key = await databaseKey(directory)

  if (!globalThis[configured]) {
    configure({ tdjson: getTdjson(), verbosityLevel: 0 })
    globalThis[configured] = true
  }

  const client = createClient({
    apiId: settings.apiId,
    apiHash: settings.apiHash,
    databaseDirectory: join(directory, 'database'),
    filesDirectory: join(directory, 'files'),
    databaseEncryptionKey: key,
    tdlibParameters: {
      use_message_database: false,
      use_secret_chats: false,
      system_language_code: 'ru',
      device_model: 'SearchBlogers CRM',
    },
  })
  return { client, uploads }
}
