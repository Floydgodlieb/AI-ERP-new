// `npm run demo`: Helder with the fictional demo company, for showing it to someone else. Its own folder and port, so
// your own books are never opened; made new at every start, so nothing a visitor typed or dropped in is kept.
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

const DIR = resolve('data/demo')
process.env.HELDER_DB = resolve(DIR, 'helder.db')
process.env.HELDER_PORT = '4681'
process.env.HELDER_DEMO = '1'

try {
  rmSync(DIR, { recursive: true, force: true })
} catch {
  console.error(`[helder] ${DIR} is in use: is the demo already running? Stop it first (Ctrl+C), then start again.`)
  process.exit(1)
}
console.log('[helder] DEMO: fictional data only, separate from your own books')
await import('./index') // after the lines above: index reads these settings while it loads
