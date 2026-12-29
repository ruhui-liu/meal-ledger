import type { Preferences } from './context'
import { isSafeId } from './validation'

// v1 saved the last filter, currency and participants as one unversioned object.
// Whitelist each setting independently so a corrupt preference never blocks entry.
export function parsePreferences(input: unknown): Preferences {
  const data =
    input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
  const currency = (v: unknown) => (v === 'CNY' ? 'CNY' : 'JPY')
  return {
    homeCur: currency(data.homeCur),
    lastCur: currency(data.lastCur),
    balScope: data.balScope === 'me' ? 'me' : 'all',
    balMode: data.balMode === 'JPY' || data.balMode === 'CNY' ? data.balMode : 'split',
    balAlgo: data.balAlgo === 'simple' ? 'simple' : 'pair',
    statsMode: data.statsMode === 'split' ? 'split' : currency(data.statsMode),
    showNext: data.showNext === 'off' ? 'off' : 'on',
    ...(Array.isArray(data.lastMembers)
      ? { lastMembers: Array.from(new Set(data.lastMembers.filter(isSafeId))) }
      : {}),
  }
}
