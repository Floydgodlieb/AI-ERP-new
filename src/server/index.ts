import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { existsSync } from 'node:fs'
import { createApp, type Ctx } from './app'
import { startDocumentQueue } from './ai/pipeline'
import { today } from './clock'
import { all, DB_PATH, get, openDb } from './db'
import { runAutopilot } from './insights/autopilot'
import { seedDemo, seedInboxReady } from './seed'
import { setupEmpty } from './seed/empty'

const PORT = Number(process.env.HELDER_PORT ?? 4680)
const HOST = '127.0.0.1' // never 0.0.0.0: the books stay on this machine

const started = performance.now()
const ctx: Ctx = { db: openDb() }
// What SQLite itself says is open, not what we meant to open: the books must live in exactly one file.
const files = all<{ name: string; file: string }>(ctx.db, 'PRAGMA database_list').map((d) => d.file)
console.log(`[helder] database file: ${DB_PATH}`)
if (files.length === 1) console.log('[helder] one database file in use')
else console.error(`[helder] WARNING: ${files.length} database files are open: ${files.join(', ')}`)

const app = createApp(ctx)
if (existsSync('dist/web/index.html')) {
  app.use('/*', serveStatic({ root: './dist/web' }))
  app.get('*', serveStatic({ path: './dist/web/index.html' })) // client-side routes
}

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => {
  // Listen first, seed after: the seed blocks for about 12 s, and with the port already open a request waits for it
  // instead of being refused (Vite's proxy answered 502 for /api/* while the port was still closed).
  if (!get(ctx.db, "SELECT 1 AS x FROM settings WHERE key = 'company'")) {
    if (process.env.HELDER_DEMO === '1') {
      console.log('[helder] empty database - loading the demo company (12 months of data)...')
      const t = performance.now()
      seedDemo(ctx.db, today())
      console.log(`[helder] demo company loaded in ${((performance.now() - t) / 1000).toFixed(1)} s`)
    } else {
      setupEmpty(ctx.db)
      console.log('[helder] empty database - started an empty company (demo data: Instellingen > Opnieuw beginnen, or npm run seed)')
    }
  }
  console.log(`[helder] ready on http://localhost:${PORT} (${((performance.now() - started) / 1000).toFixed(1)} s)`)
  // The seed reads its own inbox documents first; queueing them before that is done would read them twice.
  void seedInboxReady(ctx.db).then(() => {
    const waiting = startDocumentQueue(ctx.db)
    if (waiting) console.log(`[helder] ${waiting} document(s) from last time are being read`)
    return runAutopilot(ctx.db).done
  }).then(
    ({ created }) => created && console.log(`[helder] autopilot prepared ${created} suggestion(s) for your approval`),
    (e) => console.error('[helder] autopilot failed (the app keeps running)', e),
  )
})
