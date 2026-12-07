import { Hono } from 'hono'
import { ZodError } from 'zod'
import { DomainError, toDomainError } from '../shared/errors'
import type { ApiError } from '../shared/types'
import type { DB } from './db'
import contacts from './routes/contacts'
import items from './routes/items'
import invoices from './routes/invoices'
import purchasing from './routes/purchasing'
import bank from './routes/bank'
import ledger from './routes/ledger'
import tax from './routes/tax'
import ai from './routes/ai'
import insights from './routes/insights'
import forecast from './routes/forecast'
import settings from './routes/settings'

/** Shared by all routes. `db` is swapped when demo data is reset, so always read ctx.db at request time. */
export interface Ctx {
  db: DB
}
export type RouteModule = (ctx: Ctx) => Hono

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/
const fail = (code: string, nl: string, en: string, details?: unknown): ApiError => ({ error: { code, message: { nl, en }, details } })

// The app page may load from and send to this server only. (A policy cannot stop the page from being navigated away.)
// Inline styles: React and the charts set them. Document files keep the short policy: the browser's PDF viewer needs it.
const PAGE_POLICY = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'"

export function createApp(ctx: Ctx): Hono {
  const app = new Hono()

  // Helder has no logins: it is a single-user app on this machine. So the API only answers this
  // machine's own browser. Host check stops DNS rebinding; the custom header stops other websites
  // from posting to it (a cross-site request cannot send it without a CORS preflight, which we never grant).
  // The guard below cannot see a click that another website steers into a hidden frame of the app: the request then
  // really comes from the app. So no other origin may frame it (the inbox frames its own document files) or embed its answers.
  app.use('*', async (c, next) => {
    await next()
    c.header('X-Frame-Options', 'SAMEORIGIN')
    c.header('Content-Security-Policy', c.req.path.startsWith('/api/') ? "frame-ancestors 'self'" : PAGE_POLICY)
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
  })

  app.use('/api/*', async (c, next) => {
    if (!LOCAL_HOST.test(c.req.header('host') ?? '')) return c.json(fail('FORBIDDEN', 'Alleen lokaal bereikbaar', 'Local access only'), 403)
    // an <img>, <script> or <iframe> on another website sends no Origin on a GET, but the browser does say where it comes from
    if (c.req.header('sec-fetch-site') === 'cross-site') return c.json(fail('FORBIDDEN', 'Alleen lokaal bereikbaar', 'Local access only'), 403)
    const origin = c.req.header('origin')
    if (origin && !LOCAL_HOST.test(origin.replace(/^https?:\/\//, ''))) return c.json(fail('FORBIDDEN', 'Alleen lokaal bereikbaar', 'Local access only'), 403)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('x-helder') !== '1')
      return c.json(fail('FORBIDDEN', 'Verzoek geweigerd', 'Request refused'), 403)
    await next()
  })

  app.get('/api/health', (c) => c.json({ ok: true }))
  app.route('/api/contacts', contacts(ctx))
  app.route('/api/items', items(ctx))
  app.route('/api/invoices', invoices(ctx))
  app.route('/api/purchase-orders', purchasing(ctx))
  app.route('/api/bank', bank(ctx))
  app.route('/api/ledger', ledger(ctx))
  app.route('/api/tax', tax(ctx))
  app.route('/api/ai', ai(ctx))
  app.route('/api/insights', insights(ctx))
  app.route('/api/forecast', forecast(ctx))
  app.route('/api/settings', settings(ctx))
  app.all('/api/*', (c) => c.json(fail('NOT_FOUND', 'Niet gevonden', 'Not found'), 404))

  app.onError((e, c) => {
    const d = toDomainError(e)
    if (d instanceof DomainError) return c.json<ApiError>({ error: { code: d.code, message: d.text, details: d.details } }, d.status)
    if (e instanceof ZodError) return c.json(fail('INVALID_INPUT', 'De invoer klopt niet', 'The input is not valid', e.issues), 400)
    if (e instanceof SyntaxError) return c.json(fail('INVALID_INPUT', 'De invoer klopt niet', 'The input is not valid'), 400)
    console.error('[helder] unexpected error', e)
    return c.json(fail('INTERNAL', 'Er ging iets mis', 'Something went wrong'), 500)
  })

  return app
}
