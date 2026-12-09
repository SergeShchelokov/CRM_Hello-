import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'
import { workbookBatchesPlugin } from './server/workbook-batches.mjs'
import { telegramTestPlugin } from './server/telegram/vite-plugin.mjs'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, 'CRM_')

  const inboxOnly = mode !== 'demo' && Boolean(env.CRM_TELEGRAM_INBOX_PEER)

  return {
    define: { 'import.meta.env.CRM_INBOX_ONLY': JSON.stringify(inboxOnly) },
    plugins: [vue(), tailwindcss(), workbookBatchesPlugin(inboxOnly ? undefined : env.CRM_WORKBOOK_PATH), telegramTestPlugin(env)],
    server: { host: '127.0.0.1', port: 5186, strictPort: true },
    preview: { host: '127.0.0.1', port: 5186, strictPort: true },
    optimizeDeps: { include: ['@unovis/vue'] },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
  }
})
