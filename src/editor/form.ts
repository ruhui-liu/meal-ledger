import { createStore, get, set, del, promisifyRequest } from 'idb-keyval'
import type { Bill, Currency, Entry, Ledger, Payment, Split, SplitMode } from '../types'
import {
  activeIds,
  mealFor,
  normalized,
  other,
  read,
  today,
  type Transaction,
  isBill,
  uid,
} from '../ledger'
import { apportion, minorUnits, parseNum, roundCur } from '../calc'
import type { Preferences, EditorOptions } from '../context'
import { getConfig, getSnapshot } from '../store'
import { bookKey, tr, usesLegacy } from '../storage/config'
import { together } from '../together/contract'
import { currentUser } from '../together/api'
import { equal } from '../storage/changes'
import { isSafeId, isSafeImage } from '../validation'

export interface DishInput {
  name: string
  price: string
  members: string[]
}
export interface Form {
  amount: string
  currency: Currency
  date: string
  meal: string
  title: string
  note: string
  rate: string | null
  method: string
  payerIds: string[]
  multi: boolean
  paid: Record<string, string>
  members: string[]
  mode: SplitMode
  values: Record<string, string>
  savedAmounts?: Record<string, string>
  savedRatios?: Record<string, string>
  items: DishInput[]
  photos: string[]
  from: string
  to: string
  cross: boolean
}
export type Patch = (v: Partial<Form>) => void
export const dish = (): DishInput => ({ name: '', price: '', members: [] })

// The expression field deliberately rejects exponential notation. Expand stored
// small numbers and move the decimal point for quotes per 100 JPY without rounding.
function decimalText(value: number, shift = 0) {
  if (!Number.isFinite(value)) return String(value)
  const [mantissa, exp = '0'] = Math.abs(value).toString().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const digits = whole + fraction
  const point = whole.length + Number(exp) + shift
  const before = point <= 0 ? '0' : digits.slice(0, point).padEnd(point, '0')
  const after = (point <= 0 ? '0'.repeat(-point) + digits : digits.slice(point)).replace(/0+$/, '')
  return (value < 0 ? '-' : '') + before.replace(/^0+(?=\d)/, '') + (after ? '.' + after : '')
}
const fieldText = (value: string | number) => (typeof value === 'number' ? decimalText(value) : value)
export const textValues = (v?: Record<string, number | string>) =>
  Object.fromEntries(Object.entries(v || {}).map(([k, value]) => [k, fieldText(value)]))

export function shouldRound(source?: Transaction) {
  if (!source) return true
  if (isBill(source)) return source.split.rounding === 'minor'
  // Payments have no split or version marker. Preserve existing fractions
  // imported from v1, but keep ordinary payments at their legal precision.
  return roundCur(source.amount, source.currency) === source.amount
}

// Rounding copied inputs one by one can make a valid old bill impossible to
// save. Convert each list as a whole and show the allocated amounts up front.
function prepareCopy(bill: Bill): Bill {
  const { currency, amount, payers } = bill
  const split = { ...bill.split }
  const allocated = (values: number[]) =>
    apportion(
      values,
      values.reduce((sum, n) => sum + n, 0),
      currency,
    )
  if (split.mode === 'amount') {
    const assigned = allocated(split.members.map((id) => split.values?.[id] ?? 0))
    split.values = Object.fromEntries(split.members.map((id, i) => [id, assigned[i]]))
  }
  if (split.mode === 'items' && split.items) {
    const prices = allocated(split.items.map((item) => item.price))
    split.items = split.items.map(({ name, members }, i) => ({ name, members, price: prices[i] }))
  }
  const result = { ...bill, amount: roundCur(amount, currency), split }
  if (payers?.length) {
    const paid = apportion(
      payers.map((p) => p.amount),
      amount,
      currency,
    )
    result.payers = payers.map(({ id }, i) => ({ id, amount: paid[i] }))
  }
  return result
}

export function initialForm(
  data: Ledger,
  me: string,
  prefs: Preferences,
  options: EditorOptions,
  entry?: Transaction,
): Form {
  const active = activeIds(data)
  const last = prefs.lastMembers?.filter((id) => active.includes(id))
  const copy = !!options.copy
  const b = entry && isBill(entry) ? (copy ? prepareCopy(entry) : entry) : null
  const p = entry && !isBill(entry) ? entry : null
  const due = options.due
  const currency =
    entry?.currency || (due?.amounts.JPY ? 'JPY' : due?.amounts.CNY ? 'CNY' : prefs.lastCur)
  const payer = options.payer || b?.payer || (active.includes(me) ? me : '')
  return {
    amount: fieldText(b?.amount ?? p?.amount ?? due?.amounts[currency] ?? ''),
    currency,
    date: copy ? today() : entry?.date || today(),
    meal: b?.meal ?? mealFor(new Date().getHours()),
    title: b?.title || '',
    note: entry?.note || '',
    method: entry?.method || '',
    rate: !copy && entry?.rateSource === 'manual' && entry.rate ? decimalText(entry.rate, 2) : null,
    payerIds: b?.payers?.length ? b.payers.map((p) => p.id) : payer ? [payer] : [],
    multi: (b?.payers?.length ?? 0) > 1,
    paid: Object.fromEntries((b?.payers || []).map((p) => [p.id, decimalText(p.amount)])),
    members: b ? [...b.split.members] : last?.length ? last : active,
    mode: b?.split.mode || 'equal',
    values: textValues(b?.split.values),
    items:
      b?.split.items?.map((it) => ({ ...it, price: decimalText(it.price), members: [...it.members] })) ||
      [],
    photos: copy ? [] : [...(b?.photos || [])],
    from: p?.from || due?.from || me,
    to: p?.to || due?.to || '',
    cross: !!p?.creditCurrency && p.creditCurrency !== currency,
  }
}
export function manualRate(v: string) {
  const literal = v.trim()
  if (v.length <= 512 && /^(?:\d+\.?\d*|\.\d+)$/.test(literal)) return Number(literal + 'e-2')
  return Number(decimalText(parseNum(v), -2))
}
export const readAmount = (v: string, currency: Currency, round = true) => {
  const value = parseNum(v)
  if (!round || value < 0 || !Number.isFinite(value)) return value
  return roundCur(value, currency)
}
// A weight and an amount have different units. Restore the last inputs for
// each tab independently, including after a draft reload or a receipt scan.
export function changeForm(form: Form, patch: Partial<Form>): Form {
  if (!patch.mode || patch.mode === form.mode) return { ...form, ...patch }
  const savedAmounts = form.mode === 'amount' ? form.values : form.savedAmounts
  const savedRatios = form.mode === 'ratio' ? form.values : form.savedRatios
  const values =
    patch.mode === 'amount' ? savedAmounts : patch.mode === 'ratio' ? savedRatios : undefined
  return { ...form, savedAmounts, savedRatios, values: values ?? {}, ...patch }
}

export function buildSplit(form: Form, minor = true, previous?: Split): Split {
  const { mode, values, members, items, currency } = form
  const split: Split = { ...previous, mode, members: [...members] }
  if (minor) split.rounding = 'minor'
  if (mode !== previous?.mode || !equal(members, previous.members)) {
    delete split.values
    delete split.items
  }
  if (mode === 'ratio' || mode === 'amount') {
    split.values = Object.fromEntries(
      members.map((id) => [
        id,
        values[id]?.trim() ? readAmount(values[id], currency, minor && mode === 'amount') : 0,
      ]),
    )
  }
  if (mode === 'items') {
    split.items = items
      .filter((item) => item.name.trim() || item.price.trim())
      .map((item, i) => ({
        ...item,
        name: item.name === previous?.items?.[i]?.name ? item.name : item.name.trim(),
        price: readAmount(item.price, currency, minor),
        members: item.members.filter((id) => members.includes(id)),
      }))
  }
  return split
}
export function contributions(form: Form, amount: number, minor = true) {
  const { payerIds, paid, currency } = form
  const values = payerIds.map((id) => (paid[id]?.trim() ? readAmount(paid[id], currency, minor) : null))
  const count = values.filter((v) => v === null).length
  const units = (n: number) => (minor ? minorUnits(n, currency) : n)
  let rest = units(amount) - values.reduce<number>((total, n) => total + units(n ?? 0), 0)
  // Legacy fractional values can leave a negative machine epsilon in a blank
  // row, for instance 0.30 minus (0.10 + 0.20).
  if (!minor && Math.abs(rest) <= Number.EPSILON * Math.max(1, amount) * (values.length + 1)) rest = 0
  const remainder = minor && currency === 'CNY' ? rest / 100 : rest
  const allocated =
    count > 0 && minor && Number.isFinite(remainder) && remainder >= 0
      ? apportion(Array(count).fill(remainder / count), remainder, currency)
      : []
  let i = 0
  return payerIds.map((id, j) => ({ id, amount: values[j] ?? allocated[i++] ?? remainder / count }))
}
export function makeRecord(form: Form, payment: boolean, me: string, source?: Transaction): Transaction {
  const now = new Date().toISOString()
  const { currency, method, date, note, payerIds, photos } = form
  const minor = shouldRound(source)
  const amount = readAmount(form.amount, currency, minor)
  const common: Entry & { rateDate?: string } = {
    ...(source ?? { id: uid(payment ? 'p' : 'b'), createdAt: now, createdBy: me }),
    date,
    amount,
    currency,
    method,
    note: note === source?.note ? note : note.trim(),
  }
  // Old backups contain dated observations. Preserve them until the user changes
  // the date or chooses a different rate, including switching manual back to auto.
  if (form.rate !== null) {
    const rate = manualRate(form.rate)
    if (source?.rateSource !== 'manual' || rate !== source.rate || date !== source.date)
      delete common.rateDate
    common.rate = rate
    common.rateSource = 'manual'
  } else if (source?.rateSource === 'manual' || date !== source?.date) {
    delete common.rate
    delete common.rateSource
    delete common.rateDate
  }
  const finish = (result: Transaction) => {
    if (!source || !equal(result, source)) result.updatedAt = now
    return result
  }
  if (payment) {
    const previous = source && !isBill(source) ? source : undefined
    const row: Payment = { ...common, from: form.from, to: form.to }
    const creditCurrency = form.cross ? other(currency) : currency
    // A legacy credit can differ from the computed conversion. A note or
    // payment-method change must leave the original debt reduction intact.
    if (
      !previous ||
      previous.from !== row.from ||
      previous.to !== row.to ||
      previous.amount !== amount ||
      previous.date !== date ||
      previous.currency !== currency ||
      previous.rate !== row.rate ||
      previous.rateSource !== row.rateSource ||
      (previous.creditCurrency ?? currency) !== creditCurrency
    ) {
      delete row.creditAmount
      delete row.creditCurrency
      if (form.cross) row.creditCurrency = creditCurrency
    }
    return finish(row)
  }
  const previous = source && isBill(source) ? source : undefined
  const row: Bill = {
    ...common,
    kind: previous?.kind ?? 'meal',
    title: form.title === previous?.title ? form.title : form.title.trim(),
    meal: form.meal,
    payer:
      form.multi && previous && payerIds.includes(previous.payer) ? previous.payer : payerIds[0] || '',
    split: buildSplit(form, minor, previous?.split),
  }
  if (form.multi && payerIds.length > 1) {
    const old = new Map(previous?.payers?.map((p) => [p.id, p]))
    row.payers = contributions(form, amount, minor).map((p) => ({ ...old.get(p.id), ...p }))
  } else if (previous?.payers?.length === 1 && row.payer === previous.payer) {
    row.payers = [{ ...previous.payers[0], amount }]
  } else if (previous?.payers?.length !== 0) delete row.payers
  if (photos.length || previous?.photos?.length === 0) row.photos = [...photos]
  else delete row.photos
  return finish(row)
}
export function duplicates(data: Ledger, r: Transaction) {
  if (!isBill(r))
    return data.payments.filter(
      (x) =>
        x.date === r.date &&
        x.from === r.from &&
        x.to === r.to &&
        x.currency === r.currency &&
        x.amount === r.amount,
    )
  return data.bills.filter(
    (b) =>
      b.kind !== 'carry' &&
      b.date === r.date &&
      b.currency === r.currency &&
      (Math.abs(b.amount - r.amount) <= Math.max(r.currency === 'JPY' ? 1 : 0.01, r.amount * 0.02) ||
        (normalized(r.title) && normalized(b.title) === normalized(r.title))),
  )
}

type Draft = { f: Form; at: number; billId?: string }
type OldDraft = {
  at: number
  f: Partial<Pick<Form, 'date' | 'meal' | 'title' | 'currency' | 'note' | 'method' | 'payerIds'>> & {
    amount?: string | number
    rate?: number | null
    rateSource?: string | null
    payer?: string
    multiPay?: boolean
    payerAmt?: Record<string, number | string>
    split?: Split
  }
}
const life = 3 * 86400000
let draftStore: ReturnType<typeof createStore> | undefined
const db = () => (draftStore ??= createStore('onigiri-drafts', 'entries'))
function oldKey() {
  return 'fz.draft' + (getConfig().ledger ? ':' + getConfig().ledger : '')
}
export function draftKey() {
  if (!together) return bookKey(getConfig())
  const account = currentUser()
  return account ? 'shared:' + JSON.stringify([account.id, account.memberId]) : ''
}

// Drafts can contain unfinished calculations, but a malformed browser cache
// must not prevent the user from opening a new expense.
function checkedDraft(f: Form): Form | null {
  const ids = (v: string[]) => Array.isArray(v) && v.every(isSafeId)
  const values = (v: Record<string, string>) =>
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.entries(v).every(([k, s]) => isSafeId(k) && typeof s === 'string')
  if (
    ![f.amount, f.date, f.meal, f.title, f.note, f.method, f.from, f.to].every(
      (v) => typeof v === 'string',
    ) ||
    !(f.rate === null || typeof f.rate === 'string') ||
    !['JPY', 'CNY'].includes(f.currency) ||
    !['equal', 'items', 'ratio', 'amount'].includes(f.mode) ||
    typeof f.multi !== 'boolean' ||
    typeof f.cross !== 'boolean' ||
    !ids(f.members) ||
    !ids(f.payerIds) ||
    !values(f.values) ||
    (f.savedAmounts !== undefined && !values(f.savedAmounts)) ||
    (f.savedRatios !== undefined && !values(f.savedRatios)) ||
    !values(f.paid) ||
    !Array.isArray(f.items) ||
    !f.items.every(
      (it) => typeof it?.name === 'string' && typeof it.price === 'string' && ids(it.members),
    ) ||
    !Array.isArray(f.photos) ||
    f.photos.length > 4 ||
    !f.photos.every((src) => isSafeImage(src, 'receipts'))
  )
    return null
  return f
}

export async function loadDraft(
  key: string,
  defaults: Form,
  bills: readonly Pick<Bill, 'id'>[] = getSnapshot().data.bills,
): Promise<Form | null> {
  await drafts
  if (together && (!key || key !== draftKey())) return null
  let draft: Draft | undefined
  try {
    draft = await get<Draft>(key, db())
  } catch {
    /* legacy localStorage remains available */
  }
  if (together && key !== draftKey()) return null
  if (draft) {
    // Saving the ledger and removing its draft use separate databases. A
    // reload in between must neither resurrect a saved bill nor lose a failed one.
    if (draft.billId && bills.some((row) => row.id === draft.billId)) {
      await updateDraft(key, undefined, draft.billId).catch(() => {})
      return null
    }
    if (!Number.isFinite(draft.at) || Date.now() - draft.at >= life) {
      await del(key, db()).catch(() => {})
      return null
    }
    return draft.f ? checkedDraft({ ...defaults, ...draft.f }) : null
  }
  if (together || key !== draftKey() || !usesLegacy(getConfig())) return null
  const old = read<OldDraft | null>(oldKey(), null)
  if (!old?.f?.split || !Number.isFinite(old.at) || Date.now() - old.at >= life) return null
  const { split, rate, payer, payerIds, multiPay, payerAmt, rateSource, amount, ...fields } = old.f
  if (split.items !== undefined && !Array.isArray(split.items)) return null
  // V1 only kept payerIds up to date in multi-payer mode. For a single payer
  // the radio button wrote to payer, even if a stale payerIds list existed.
  return checkedDraft({
    ...defaults,
    ...fields,
    amount: fieldText(amount ?? defaults.amount),
    payerIds: multiPay || payer === undefined ? (payerIds ?? []) : payer ? [payer] : [],
    multi: !!multiPay,
    paid: textValues(payerAmt),
    rate: rateSource === 'manual' && rate ? decimalText(rate, 2) : null,
    members: split.members,
    mode: split.mode,
    values: textValues(split.values),
    items: (split.items || []).map((i) => ({
      ...i,
      price: fieldText(i?.price ?? ''),
      members: i?.members ?? [],
    })),
    photos: [],
  })
}

// Bind this exact form to the ID about to be committed. Only consume that
// version afterwards. Another tab may already be working on the next meal
// while this one waits for a remote sync.
function submitDraft(key: string, form: Form | undefined, billId: string) {
  return db()('readwrite', (store) => {
    const done = promisifyRequest(store.transaction)
    const read = store.get(key)
    read.onsuccess = () => {
      const current: Draft | undefined = read.result
      if (form) {
        if (current?.f && !equal(current.f, form)) return
        store.put({ f: form, at: Date.now(), billId } satisfies Draft, key)
      } else if (current?.billId === billId) store.delete(key)
    }
    return done
  })
}

let drafts = Promise.resolve()
export function updateDraft(key: string, form?: Form, billId?: string) {
  // Honor event order so a final removal always follows any pending writes.
  const next = drafts.then(async () => {
    if (together && (!key || key !== draftKey())) {
      throw new Error(tr('登录账号已切换，请重新打开。', 'Account changed. Please reopen the form.'))
    }
    if (billId) await submitDraft(key, form, billId)
    else if (form) await set(key, { f: form, at: Date.now() }, db())
    else await del(key, db())
    if (!together && key === draftKey() && usesLegacy(getConfig())) localStorage.removeItem(oldKey())
  })
  drafts = next.catch(() => {})
  return next
}
