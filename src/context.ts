import type { SettlementTarget } from './settlement'
import { createContext, useContext, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Currency, Language, Ledger, Member, Mode, Operation } from './types'
import { errorText, type Due, type Filters, type Tr } from './ledger'
import type { StoreState } from './store'

export type Page = 'home' | 'bills' | 'balances' | 'stats' | 'settings'
export type EditorOptions = {
  kind: 'editor'
  type?: 'bill' | 'payment'
  id?: string
  copy?: string
  due?: Due
  simple?: boolean
  payer?: string
}
export type Panel =
  | EditorOptions
  | { kind: 'settle'; target: SettlementTarget }
  | { kind: 'detail'; id: string }
  | { kind: 'pair'; a: string; b: string; mode: Mode; simple?: boolean }
  | { kind: 'share'; title: string; text: string }
  | { kind: 'photo'; title: string; photos: string[]; start?: number }
  | {
      kind:
        | 'members'
        | 'identity'
        | 'sync'
        | 'books'
        | 'methods'
        | 'history'
        | 'backup'
        | 'rate'
        | 'appearance'
        | 'scanner'
        | 'search'
        | 'next'
    }
  | { kind: 'member'; id?: string; onSave?: (m: Member) => void }
export type Preferences = {
  homeCur: Currency
  lastCur: Currency
  lastMembers?: string[]
  balScope: 'me' | 'all'
  balMode: Mode
  balAlgo: 'pair' | 'simple'
  statsMode: Mode
  showNext: 'on' | 'off'
}
export type Confirm = { title: string; body: ReactNode; confirm: string; danger?: boolean }
export type Toast = (message: string, kind?: 'success' | 'info' | 'error') => void
export interface AppContext {
  state: StoreState
  d: Ledger
  book: string
  lang: Language
  setLang: (lang: Language) => void
  tr: Tr
  t: (name: string) => string
  member: (id: string) => Member
  me: string
  identify: (id: string) => Promise<void>
  prefs: Preferences
  setPrefs: (patch: Partial<Preferences>) => void
  page: Page
  go: (to: Page, filters?: Filters) => void
  month: string
  setMonth: (v: string) => void
  show: (panel: Panel) => void
  back: () => void
  close: () => void
  ask: (o: Confirm) => Promise<boolean>
  toast: Toast
  save: (op: Operation, message: string, expected?: Ledger) => Promise<void>
  canWrite: boolean
  masked: boolean
  setMasked: (v: boolean) => void
}
export const Context = createContext<AppContext | null>(null)
export function useApp() {
  const value = useContext(Context)
  if (!value) throw new Error('Missing app context')
  return value
}
export function useTask() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const run = async (fn: () => Promise<unknown>) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  return { busy, error, setError, run }
}
