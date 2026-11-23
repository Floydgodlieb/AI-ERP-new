// What Overzicht shows, over HTTP. Mounted at /api/insights.
import { Hono } from 'hono'
import { z } from 'zod'
import type { Counts } from '../../shared/types'
import type { Ctx } from '../app'
import { runAutopilot, type AutopilotResult } from '../insights/autopilot'
import { briefing, type Briefing } from '../insights/briefing'
import { counts } from '../insights/counts'
import { dismissInsight, insights, restoreInsight, stockAdvice, taxDue, type Insight, type TaxCard } from '../insights/detectors'
import { kpis, type Kpis } from '../insights/kpis'

/** The home screen in one call. `tax` = what the tax card is about: a return to file or pay, else the running period; null without one. */
export interface Overview { counts: Counts; kpis: Kpis; insights: Insight[]; tax: TaxCard | null }
export interface Dismissal { key: string; dismissed_until: string | null } // null = showing again

const KpiQuery = z.object({ months: z.coerce.number().int().min(1).max(36).optional() })
const Key = z.string().max(100).regex(/^[a-z-]+(:[\w-]+)*$/) // the shape of every insight key, e.g. 'stockout:12'
const BriefingQuery = z.object({ lang: z.enum(['nl', 'en']).default('nl') })
const Dismiss = z.object({ until: z.iso.date().optional() })

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/counts', (c) => c.json<Counts>(counts(ctx.db)))
  app.get('/kpis', (c) => c.json<Kpis>(kpis(ctx.db, KpiQuery.parse(c.req.query()))))
  // the home screen's eight (at most two of a kind); ?all=1 gives every insight
  app.get('/insights', (c) => c.json<Insight[]>(insights(ctx.db, c.req.query('all') === '1' ? Infinity : 8)))

  app.get('/overview', (c) => {
    const advice = stockAdvice(ctx.db) // the reorder count and the stock insights read the same advice
    return c.json<Overview>({ counts: counts(ctx.db, advice), kpis: kpis(ctx.db), insights: insights(ctx.db, 8, advice), tax: taxDue(ctx.db) })
  })

  // without a body or a date: hidden for 30 days
  app.post('/insights/:key/dismiss', async (c) => {
    const body = await c.req.text()
    return c.json<Dismissal>(dismissInsight(ctx.db, Key.parse(c.req.param('key')), Dismiss.parse(body ? JSON.parse(body) : {}).until))
  })

  app.delete('/insights/:key/dismiss', (c) => {
    const key = Key.parse(c.req.param('key'))
    restoreInsight(ctx.db, key)
    return c.json<Dismissal>({ key, dismissed_until: null })
  })

  // the template text at once; the model's wording follows on a later call when it is slow
  app.get('/briefing', async (c) => c.json<Briefing>(await briefing(ctx.db, BriefingQuery.parse(c.req.query()).lang)))

  // prepares proposals only (bank matches by the rules, reorders, reminders); running it again creates nothing new
  app.post('/autopilot/run', async (c) => c.json<AutopilotResult>(await runAutopilot(ctx.db).done))

  return app
}
