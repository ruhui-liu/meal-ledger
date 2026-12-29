import type { Preferences } from './context'
import { settlementTransfers } from './settlement'
import {
  convert,
  isZero,
  netByMember,
  outstanding,
  payersOf,
  rateOf,
  roundCur,
  type Amounts,
  type DateRange,
  type Totals,
} from './calc'
import type { Bill, Currency, Language, Ledger, Mode, Payment, SplitMode } from './types'

export type Transaction = Bill | Payment
export type Tr = (zh: string, en: string) => string
export const currencies: Currency[] = ['JPY', 'CNY']
export const meals = ['早餐', '午餐', '晚餐', '夜宵', '其他']
export const qrTypes = ['微信支付', '支付宝', 'PayPay']
export const splitTypes: Record<SplitMode, string> = {
  equal: '平均分',
  amount: '指定金额',
  ratio: '按比例',
  items: '按菜分',
}
const en: Record<string, string> = {
  早餐: 'Breakfast',
  午餐: 'Lunch',
  晚餐: 'Dinner',
  夜宵: 'Late meal',
  其他: 'Other',
  刷卡: 'Card',
  现金: 'Cash',
  支付宝: 'Alipay',
  微信支付: 'WeChat Pay',
  平均分: 'Equal',
  指定金额: 'Amounts',
  按比例: 'Weights',
  按菜分: 'Items',
  期初结转: 'Opening balance',
  还款: 'Payment',
  消费: 'Expense',
  未记录: 'Unspecified',
  未命名: 'Untitled',
  日元: 'Japanese yen',
  人民币: 'Chinese yuan',
}
export const translate = (name: string, lang: Language) =>
  lang === 'en' && Object.hasOwn(en, name) ? en[name] : name
export const other = (cur: Currency): Currency => (cur === 'JPY' ? 'CNY' : 'JPY')
export const converted = (amt: Totals, cur: Currency) => (cur === 'JPY' ? amt.toJPY : amt.toCNY)
export const amtIn = (amt: Totals, mode: Mode): Amounts =>
  mode === 'split' ? { JPY: amt.JPY, CNY: amt.CNY } : { [mode]: converted(amt, mode) }
export const uid = (prefix: string) =>
  prefix + '_' + Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(1))[0].toString(36)
export const isBill = (r: Transaction): r is Bill => 'split' in r
export const typeOf = (r: Transaction) =>
  !isBill(r) ? '还款' : r.kind === 'carry' ? '期初结转' : r.meal || '消费'
export const nameOf = (data: Ledger, id: string) => data.members.find((m) => m.id === id)?.name || id
export const activeIds = (data: Ledger) => data.members.filter((m) => !m.inactive).map((m) => m.id)
export const titleOf = (r: Transaction, data: Ledger, lang: Language) =>
  isBill(r) ? r.title || translate(typeOf(r), lang) : nameOf(data, r.from) + ' → ' + nameOf(data, r.to)
export const allEntries = (data: Ledger) =>
  [...data.bills, ...data.payments]
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''))
export const entryOf = (data: Ledger, id: string): Transaction | undefined =>
  data.bills.find((b) => b.id === id) || data.payments.find((p) => p.id === id)
export const toggle = <T>(items: T[], value: T) =>
  items.includes(value) ? items.filter((i) => i !== value) : [...items, value]
export const normalized = (name: string) =>
  name.normalize('NFKC').trim().toLowerCase().replace(/\s/g, '')
const amountFormats = {
  CNY: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  JPY: new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }),
}
export const number = (v: number, cur: Currency) =>
  Number.isFinite(v) ? amountFormats[cur].format(roundCur(Math.abs(v), cur)) : '—'
export const unit = (cur: Currency, lang: Language) =>
  lang === 'en' ? cur : cur === 'JPY' ? '円' : '元'
export const moneyText = (n: number, cur: Currency, lang: Language) =>
  (n < 0 && !isZero(n, cur) ? '−' : '') + number(n, cur) + ' ' + unit(cur, lang)
export const amountsText = (amts: Amounts, lang: Language) =>
  currencies
    .filter((c) => !isZero(amts[c] || 0, c))
    .map((c) => moneyText(amts[c]!, c, lang))
    .join(' + ')
export const pad = (v: number) => String(v).padStart(2, '0')
export const dayKey = (d: Date) =>
  [String(d.getFullYear()).padStart(4, '0'), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
export const today = () => dayKey(new Date())
export const currentMonth = () => today().slice(0, 7)
export const startMonth = (data: Ledger) => {
  let latest = ''
  for (const list of [data.bills, data.payments])
    for (const entry of list) if (entry.date > latest) latest = entry.date
  const month = latest.slice(0, 7)
  const now = currentMonth()
  return month && month < now ? month : now
}
// An entry is a calendar date, independent of the current time zone. Keep
// the small fixed set of formatters off the hot path when filtering a ledger.
const dateFormats = new Map<string, Intl.DateTimeFormat>()
function formatDate(key: string, lang: Language, full: boolean, weekday: boolean, monthOnly: boolean) {
  const token = [lang, full, weekday, monthOnly].join('-')
  let fmt = dateFormats.get(token)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', {
      timeZone: 'UTC',
      ...(full ? { year: 'numeric' } : {}),
      month: 'short',
      ...(monthOnly ? {} : { day: 'numeric' }),
      ...(weekday ? { weekday: 'short' } : {}),
    })
    dateFormats.set(token, fmt)
  }
  const timestamp = Date.parse(key + 'T00:00:00Z')
  return Number.isFinite(timestamp) ? fmt.format(timestamp) : '—'
}
export const prettyDate = (key: string, lang: Language, full = false, weekday = false) =>
  formatDate(key, lang, full, weekday, false)
export const monthLabel = (key: string, lang: Language, year = true) => {
  const [y, m] = key.split('-').map(Number)
  if (lang === 'zh') return (year ? y + '年' : '') + m + '月'
  return formatDate(key + '-01', lang, year, false, true)
}
export const monthOffset = (month: string, delta: number) => {
  const [y, m] = month.split('-').map(Number)
  const n = Math.min(9999 * 12 - 1, Math.max(0, (y - 1) * 12 + m - 1 + delta))
  return String(Math.floor(n / 12) + 1).padStart(4, '0') + '-' + pad((n % 12) + 1)
}
export const monthRange = (month: string): DateRange => {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(0)
  last.setUTCFullYear(y, m, 0)
  return { from: month + '-01', to: month + '-' + pad(last.getUTCDate()) }
}
export const inRange = (date: string, range: DateRange) =>
  (!range.from || date >= range.from) && (!range.to || date <= range.to)
export const mealFor = (hour: number) =>
  hour < 4 ? '夜宵' : hour < 10 ? '早餐' : hour < 16 ? '午餐' : hour < 22 ? '晚餐' : '夜宵'

export type Filters = DateRange & {
  person?: string
  role?: 'involved' | 'paid' | 'shared'
  category?: string
  method?: string
  currency?: Currency
  q?: string
  place?: string
}
export const matches = (r: Transaction, d: Ledger, lang: Language, f: Filters) => {
  if (!inRange(r.date, f)) return false
  if (f.currency && r.currency !== f.currency) return false
  if (f.method && (!isBill(r) || r.kind === 'carry' || (r.method || '未记录') !== f.method)) return false
  if (f.place && (!isBill(r) || r.title.trim() !== f.place || r.kind === 'carry')) return false
  if (
    f.category &&
    (f.category === 'expense' ? !isBill(r) || r.kind === 'carry' : typeOf(r) !== f.category)
  )
    return false
  const payers = isBill(r) ? payersOf(r).map((p) => p.id) : [r.from]
  const participants = isBill(r) ? r.split.members : [r.to]
  if (
    f.person &&
    !(
      f.role === 'paid' ? payers : f.role === 'shared' ? participants : [...payers, ...participants]
    ).includes(f.person)
  )
    return false
  if (f.q) {
    const parts = [
      titleOf(r, d, lang),
      r.date,
      r.amount.toString(),
      typeOf(r),
      translate(typeOf(r), lang),
      r.note,
      r.currency,
      r.method,
      translate(r.method, lang),
    ]
    for (const id of [...participants, ...payers]) {
      const member = d.members.find((m) => m.id === id)
      if (member) parts.push(member.name, member.short)
    }
    if (isBill(r)) parts.push(...(r.split.items || []).map((item) => item.name))
    return normalized(parts.join(' | ')).includes(normalized(f.q))
  }
  return true
}
export type Due = { from: string; to: string; amounts: Amounts }
export function debts(d: Ledger, mode: Mode, simple = false) {
  const rows = settlementTransfers(d, mode, simple)
  const grouped = new Map<string, Due>()
  for (const row of rows) {
    const key = row.from + '|' + row.to
    const due: Due = grouped.get(key) ?? { from: row.from, to: row.to, amounts: {} }
    due.amounts[row.cur] = (due.amounts[row.cur] || 0) + row.amt
    grouped.set(key, due)
  }
  const rate = rateOf({ date: today() }, d)
  const sum = (r: Due) => (r.amounts.CNY || 0) + convert(r.amounts.JPY || 0, 'JPY', 'CNY', rate)
  return [...grouped.values()].sort((a, b) => sum(b) - sum(a))
}
// The overview and settlement page must use the same currency, scope and
// recipients. A zero converted total alone doesn't settle the original debts.
export function settlementView(
  d: Ledger,
  prefs: Pick<Preferences, 'balMode' | 'balAlgo' | 'balScope'>,
  me: string,
) {
  const mode = prefs.balMode
  const simple = prefs.balAlgo === 'simple'
  const mine = prefs.balScope === 'me' && !!me
  const visible = (r: { from: string; to: string }) => r.from === me || r.to === me
  const all = debts(d, mode, simple)
  const rows = mine ? all.filter(visible) : all
  const any = !!rows.length || outstanding(d).some((r) => !mine || visible(r))
  return { mode, simple, mine, all, rows, any }
}
export function nextPayer(d: Ledger) {
  const net = netByMember(d, 'CNY')
  const best = activeIds(d)
    .map((id) => ({ id, amt: -(net[id]?.CNY || 0) }))
    .sort((a, b) => b.amt - a.amt)[0]
  return best?.amt >= 0.5 ? best : null
}

export function read<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? initial
  } catch {
    return initial
  }
}
export function write(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
export function readText(key: string) {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
export function writeText(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* UI preferences can stay in memory */
  }
}
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
