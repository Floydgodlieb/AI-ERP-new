import { DomainError } from '../../shared/errors'
import { nl } from './nl'
import type { JurisdictionPack } from './types'

export type * from './types'

const packs = new Map<string, JurisdictionPack>()

export function registerPack(pack: JurisdictionPack): void {
  packs.set(pack.code, pack)
}

export function getPack(code: string): JurisdictionPack {
  const pack = packs.get(code)
  if (!pack) throw new DomainError('UNKNOWN_JURISDICTION', { nl: `Land ${code} wordt niet ondersteund`, en: `Country ${code} is not supported` })
  return pack
}

registerPack(nl)
