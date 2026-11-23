// Customers and suppliers over HTTP. Mounted at /api/contacts.
import { Hono } from 'hono'
import { z } from 'zod'
import { ContactInput, type Contact } from '../../shared/types'
import type { Ctx } from '../app'
import { listInvoices, type InvoiceListRow } from '../core/documents'
import { createContact, getContact, listContacts, updateContact } from '../core/masterdata'
import { knowledgeOf, openAmounts, type OpenAmounts } from '../insights/knowledge'

/** A contact with what is still to be received from and to be paid to it (base currency). */
export type ContactRow = Contact & OpenAmounts
export interface ContactDetail { contact: Contact; open: OpenAmounts; documents: InvoiceListRow[] } // documents: the newest 10, drafts included

const Id = z.coerce.number().int().positive()
const ListQuery = z.object({
  kind: z.enum(['customer', 'supplier']).optional(), // also returns contacts that are both
  text: z.string().trim().toLowerCase().optional(),
  active: z.enum(['true', 'false']).optional(),
})
// the fields themselves are checked by updateContact, against the contact as it is now
const Patch = z.looseObject({ active: z.boolean().optional() })
const SEARCHED = ['name', 'city', 'email', 'company_no', 'vat_id', 'iban'] as const

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/', (c) => {
    const q = ListQuery.parse(c.req.query())
    return c.json(listContacts(ctx.db, q.kind)
      .filter((k) => (!q.active || !!k.active === (q.active === 'true')) && (!q.text || SEARCHED.some((f) => k[f]?.toLowerCase().includes(q.text!))))
      // shortcut: one query per contact, add the open amounts up in SQL when a company has thousands of contacts
      .map((k): ContactRow => ({ ...k, ...openAmounts(ctx.db, k.id) })))
  })

  app.get('/:id', (c) => {
    const id = Id.parse(c.req.param('id'))
    return c.json<ContactDetail>({ contact: getContact(ctx.db, id), open: openAmounts(ctx.db, id), documents: listInvoices(ctx.db, { contact_id: id }).slice(0, 10) })
  })

  app.get('/:id/knowledge', (c) => c.json(knowledgeOf(ctx.db, Id.parse(c.req.param('id')))))

  app.post('/', async (c) => c.json(createContact(ctx.db, ContactInput.parse(await c.req.json())), 201))

  // only the fields that are sent change; { active: false } archives
  app.put('/:id', async (c) => c.json(updateContact(ctx.db, Id.parse(c.req.param('id')), Patch.parse(await c.req.json()))))

  return app
}
