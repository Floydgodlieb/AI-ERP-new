import { isISODate, localToday, type ISODate } from '../shared/dates'
import { DomainError } from '../shared/errors'

/** "Today" for all business logic. HELDER_TODAY pins it for tests and reproducible demos. */
export function today(): ISODate {
  const pinned = process.env.HELDER_TODAY
  return pinned && isISODate(pinned) ? pinned : localToday()
}

/** `date` when it is not after today. Every tile and list shows the books as of today: money or stock booked on a later day would be on one screen and not on the next. */
export function notAfterToday(date: ISODate): ISODate {
  if (date > today()) throw new DomainError('DATE_IN_FUTURE', { nl: 'Deze datum ligt na vandaag', en: 'This date is after today' })
  return date
}
