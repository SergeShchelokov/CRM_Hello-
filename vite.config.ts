import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { workbookBatchesPlugin } from './server/workbook-batches.mjs'
import { telegramTestPlugin } from './server/telegram/vite-plugin.mjs'

import { qaDirectory, readRoster } from './server/qa-roster.mjs'
import { openSimulation } from './server/qa-simulation.mjs'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig(async ({ mode, command }) => {
  const qa = mode === 'qa'
  const env = loadEnv(mode, projectRoot, qa ? 'QA_' : 'CRM_')
  const inboxOnly = qa || (mode !== 'demo' && Boolean(env.CRM_TELEGRAM_INBOX_PEER))
  const port = qa ? 5196 : 5186
  let backend
  if (qa && command === 'serve') {
    if (!env.QA_WORKBOOK_PATH) throw new Error('Укажите QA_WORKBOOK_PATH в .env.qa.local.')
    const accounts = await readRoster(qaDirectory)
    backend = telegramTestPlugin({ CRM_WORKBOOK_PATH: env.QA_WORKBOOK_PATH }, undefined, {
      accounts, open: () => openSimulation(qaDirectory, accounts),
    })
  } else if (!qa) {
    backend = telegramTestPlugin(env)
  }

  return {
    define: { 'import.meta.env.CRM_INBOX_ONLY': JSON.stringify(inboxOnly) },
    plugins: [vue(), tailwindcss(), workbookBatchesPlugin(inboxOnly ? undefined : env.CRM_WORKBOOK_PATH), backend],
    build: { outDir: qa ? 'dist-qa' : 'dist' },
    server: { host: '127.0.0.1', port, strictPort: true },
    preview: { host: '127.0.0.1', port, strictPort: true },
    optimizeDeps: { include: ['@unovis/vue'] },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
  }
})
