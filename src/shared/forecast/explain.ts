// "Waarom?" as data: every headline figure of the engine comes with the formula that produced it,
// filled in, so the UI can show the arithmetic without re-implementing it.
import type { ISODate } from '../dates'
import type { L10n } from '../errors'

export type Unit = 'cents' | 'bp' | 'days' | 'months' | 'count' | 'milli' | 'milli_per_day' | 'factor'

export interface Term {
  key: string
  label: L10n
  value: number
  unit: Unit
}

/** `expression` is written in the keys of `terms`; `result` is what it comes to; `date` is the day it refers to. */
export interface Formula {
  key: string
  title: L10n
  expression: string
  terms: Term[]
  result: Term
  date?: ISODate
}

export const term = (key: string, nl: string, en: string, value: number, unit: Unit): Term => ({ key, label: { nl, en }, value, unit })
