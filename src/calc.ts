import type {
  Bill,
  Currency,
  Entry,
  Language,
  Ledger,
  Mode,
  Payment,
  Rates,
  SettlementAllocation,
} from './types'
import { apportion, isZero, minorUnits, roundCur, splitContributions } from './rounding'
export { apportion, isZero, minorUnits, roundCur } from './rounding'

export type Amounts = Partial<Record<Currency, number>>
export type Debt = { from: string; to: string; cur: Currency; amt: number }
export type Flow = Debt & { date: string; rate: number } & (
    { type: 'bill'; ref: Bill } | { type: 'payment'; ref: Payment }
  )
export type HistoryFlow = Flow & { sign: 1 | -1; vcur: Currency; vamt: number }
export type DateRange = { from?: string; to?: string }
export type Totals = { JPY: number; CNY: number; toJPY: number; toCNY: number }
export type Summary = { count: number; amt: Totals }
export type MemberStats = { paidCount: number; joinCount: number; paid: Totals; used: Totals }
export type Stats = {
  per: Record<string, MemberStats>
  total: Summary
  methods: Record<string, Summary>
  places: Record<string, Summary>
}

type Transactions = Pick<Ledger, 'bills' | 'payments'>
type Rated = Pick<Entry, 'date' | 'rate' | 'rateSource'>
type RateInfo = { date: string; rate: number; exact: boolean }

const currencies: Currency[] = ['JPY', 'CNY']
const other: Record<Currency, Currency> = { JPY: 'CNY', CNY: 'JPY' }
const defaultRate = 0.047

// Member IDs and user-defined store and method names can coincide with inherited JS properties.
const dictionary = <T>(): Record<string, T> => Object.create(null)
const isCurrency = (value: unknown): value is Currency => value === 'JPY' || value === 'CNY'
const positive = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0
const nonnegative = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER / 100

// Both exchange directions must be representable. Very small positive rates can
// otherwise turn an amount into Infinity and prevent the matching loop from finishing.
export const isValidRate = (rate: number | undefined): rate is number =>
  positive(rate) && nonnegative(rate) && nonnegative(1 / rate)

/** Parse the amount field as arithmetic, never as executable JavaScript. */
export function parseNum(input: unknown): number {
  if (typeof input === 'number') return Number.isFinite(input) ? input : NaN
  if (typeof input !== 'string' || input.length > 512) return NaN

  const normalized = input
    .replace(/[０-９．，＋－＊／（）]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[×xX]/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
  if (/[\d.]\s*[円元¥￥]+\s*[\d.]/.test(normalized)) return NaN
  const text = normalized.replace(/[\s円元¥￥]/g, '')
  if (!text) return NaN

  let pos = 0
  function factor(): number {
    const token = text[pos]
    if (token === '-' || token === '+') {
      pos++
      return token === '-' ? -factor() : factor()
    }
    if (token === '(') {
      pos++
      const value = expression()
      if (text[pos++] !== ')') return NaN
      return value
    }
    const number = /^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)/.exec(text.slice(pos))
    if (!number) return NaN
    pos += number[0].length
    const value = Number(number[0].replace(/,/g, ''))
    return Number.isFinite(value) ? value : NaN
  }
  function term() {
    let value = factor()
    while (text[pos] === '*' || text[pos] === '/') {
      const op = text[pos++]
      const next = factor()
      value = op === '*' ? value * next : value / next
      if (!Number.isFinite(value)) return NaN
    }
    return value
  }
  function expression() {
    let value = term()
    while (text[pos] === '+' || text[pos] === '-') {
      const op = text[pos++]
      const next = term()
      value = op === '+' ? value + next : value - next
      if (!Number.isFinite(value)) return NaN
    }
    return value
  }
  const result = expression()
  return pos === text.length && Number.isFinite(result) ? result : NaN
}

export function isLedgerDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000'))
    return false
  const value = new Date(date + 'T00:00:00Z')
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date
}

let table: Rates = dictionary()
let dates: string[] = []

/** Rates are CNY per JPY. Keep only usable dates so a bad observation cannot poison a fallback. */
export function setRateTable(rates?: Rates | null) {
  table = dictionary()
  for (const [date, rate] of Object.entries(rates ?? {})) {
    if (isLedgerDate(date) && isValidRate(rate)) table[date] = rate
  }
  dates = Object.keys(table).sort()
}

export function latestRateDate() {
  return dates.at(-1) ?? ''
}

export function rateInfo(date: string): RateInfo | null {
  if (!dates.length || !date) return null
  if (table[date]) return { date, rate: table[date], exact: true }

  // Latest publication before the entry date, or the first publication for older records.
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (dates[mid] <= date) lo = mid + 1
    else hi = mid
  }
  const found = dates[Math.max(0, lo - 1)]
  return { date: found, rate: table[found], exact: false }
}

function resolver(data: Transactions) {
  let stored: { date: string; rate: number }[] | undefined
  return (entry: Rated) => {
    if (entry.rateSource === 'manual' && isValidRate(entry.rate)) return entry.rate
    const daily = rateInfo(entry.date)
    if (daily) return daily.rate
    if (isValidRate(entry.rate)) return entry.rate

    // Old backups may carry rates directly on records, including pre-UnionPay sources.
    stored ??= [...data.bills, ...data.payments]
      .flatMap((r) => (isValidRate(r.rate) ? [{ date: r.date, rate: r.rate }] : []))
      .sort((a, b) => a.date.localeCompare(b.date))
    let best = stored[0]?.rate ?? defaultRate
    for (const r of stored) {
      if (r.date > entry.date) break
      best = r.rate
    }
    return best
  }
}

export function rateOf(entry: Rated, data: Transactions) {
  return resolver(data)(entry)
}

export function convert(x: number, from: Currency, to: Currency, rate?: number) {
  if (from === to) return x
  const r = isValidRate(rate) ? rate : defaultRate
  return from === 'JPY' ? x * r : x / r
}

/** Historical ledgers retain full fractional shares. The operation order also preserves their balances. */
function exactShares(bill: Pick<Bill, 'amount' | 'split'>): Record<string, number> {
  const split = bill.split
  const ids = split.members
  const out = dictionary<number>()
  if (!ids.length) return out
  const amount = Number.isFinite(bill.amount) ? bill.amount : 0
  const value = (id: string) => {
    const v = split.values?.[id]
    return v !== undefined && Number.isFinite(v) ? v : 0
  }

  switch (split.mode) {
    case 'amount': {
      const allocated = ids.reduce((sum, id) => sum + value(id), 0)
      const remainder = (amount - allocated) / ids.length
      for (const id of ids) out[id] = value(id) + remainder
      break
    }
    case 'ratio': {
      const weight = (id: string) => Math.max(0, value(id))
      const total = ids.reduce((sum, id) => sum + weight(id), 0)
      for (const id of ids) {
        const numerator = weight(id)
        out[id] =
          total <= 0 ? 0 : split.rounding ? amount * (numerator / total) : (amount * numerator) / total
      }
      break
    }
    case 'items': {
      const active = new Set(ids)
      for (const id of ids) out[id] = 0
      let subtotal = 0
      for (const item of split.items ?? []) {
        if (!positive(item.price)) continue
        const selected = item.members.filter((id) => active.has(id))
        const who = selected.length ? selected : ids
        for (const id of who) out[id] += item.price / who.length
        subtotal += item.price
      }
      // Service charge, tax and discounts follow each person's subtotal.
      const extra = amount - subtotal
      for (const id of ids) {
        if (subtotal <= 0) out[id] = amount / ids.length
        else if (split.rounding) out[id] = amount * (out[id] / subtotal)
        else out[id] += (extra * out[id]) / subtotal
      }
      break
    }
    default:
      for (const id of ids) out[id] = amount / ids.length
  }
  return out
}

/** Display shares that add up to the displayed bill total. */
export function roundedSharesOf(
  bill: Pick<Bill, 'amount' | 'split' | 'currency'>,
): Record<string, number> {
  const shares = exactShares(bill)
  const ids = bill.split.members
  const rounded = apportion(
    ids.map((id) => shares[id]),
    bill.amount,
    bill.currency,
  )
  return Object.fromEntries(ids.map((id, i) => [id, rounded[i]]))
}

export function sharesOf(bill: Pick<Bill, 'amount' | 'split' | 'currency'>): Record<string, number> {
  return bill.split.rounding === 'minor' ? roundedSharesOf(bill) : exactShares(bill)
}

export function payersOf(bill: Pick<Bill, 'payers' | 'payer' | 'amount'>) {
  if (bill.payers?.length) return bill.payers.map((p) => ({ id: p.id, amt: p.amount || 0 }))
  return bill.payer ? [{ id: bill.payer, amt: bill.amount || 0 }] : []
}

function entryError(entry: Entry, lang: Language, netting = false) {
  const en = lang === 'en'
  if (!isLedgerDate(entry.date)) return en ? 'Choose a valid date.' : '请选择有效日期'
  if (!isCurrency(entry.currency)) return en ? 'Choose JPY or CNY.' : '请选择日元或人民币'
  if (
    !nonnegative(entry.amount) ||
    (isZero(entry.amount, entry.currency) && !(netting && entry.amount === 0))
  ) {
    return en ? 'Enter a valid amount greater than zero.' : '请输入大于零的有效金额'
  }
  if (entry.rateSource === 'manual' || entry.rate !== undefined) {
    if (
      !isValidRate(entry.rate) ||
      !nonnegative(convert(entry.amount, entry.currency, other[entry.currency], entry.rate))
    ) {
      return en ? 'Enter a valid exchange rate greater than zero.' : '请输入大于零的有效汇率'
    }
  }
  return null
}

export function paymentError(p: Payment, lang: Language = 'zh'): string | null {
  const error = entryError(p, lang, Boolean(p.settlementGroup && p.allocations?.length))
  if (error) return error
  const en = lang === 'en'
  if (!p.from || !p.to) return en ? 'Choose a sender and a recipient.' : '请选择付款人和收款人'
  if (p.from === p.to) return en ? 'Sender and recipient must differ.' : '付款人和收款人不能是同一个人'
  if (p.creditCurrency !== undefined && !isCurrency(p.creditCurrency)) {
    return en ? 'Choose a valid credit currency.' : '请选择有效的抵扣币种'
  }
  if (p.creditAmount !== undefined && (!positive(p.creditAmount) || !nonnegative(p.creditAmount))) {
    return en ? 'Enter a valid credit amount.' : '请输入有效的抵扣金额'
  }
  return null
}

export function billError(
  bill: Bill,
  nameOf = (id: string) => id,
  lang: Language = 'zh',
): string | null {
  const error = entryError(bill, lang)
  if (error) return error
  const en = lang === 'en'
  if (!bill.payer) return en ? 'Choose a payer.' : '请选择付款人'
  const { members, mode, items, values, rounding } = bill.split
  const strict = rounding === 'minor'
  if (rounding !== undefined && !strict) {
    return en ? 'Unknown rounding method.' : '不支持此分摊取整方式'
  }
  const legal = (n: number) => roundCur(n, bill.currency) === n
  const units = (n: number) => minorUnits(n, bill.currency)
  const precisionError =
    bill.currency === 'JPY'
      ? en
        ? 'Use whole yen for all amounts.'
        : '日元金额应为整数'
      : en
        ? 'Use at most two decimal places for CNY amounts.'
        : '人民币金额最多保留两位小数'
  if (strict && !legal(bill.amount)) return precisionError
  if (bill.payers?.length) {
    const ids = new Set(bill.payers.map((p) => p.id))
    if (!ids.has(bill.payer) || ids.size !== bill.payers.length || ids.has('')) {
      return en ? 'Check the list of payers.' : '请检查付款人列表是否正确、有无重复'
    }
    if (bill.payers.some((p) => !nonnegative(p.amount))) {
      return en ? 'Check the amounts paid.' : '付款金额格式不对'
    }
    if (strict && bill.payers.some((p) => !legal(p.amount))) return precisionError
    const sum = bill.payers.reduce((s, p) => s + p.amount, 0)
    const mismatch = strict
      ? bill.payers.reduce((s, p) => s + units(p.amount), 0) !== units(bill.amount)
      : Math.abs(sum - bill.amount) > tolerance(sum, bill.amount, bill.payers.length)
    if (!sum || mismatch) {
      return en
        ? `Payers contributed ${+sum.toFixed(2)}, but the total is ${bill.amount}.`
        : `各付款人金额合计 ${+sum.toFixed(2)}，和总额 ${bill.amount} 不一致`
    }
  }

  const ids = new Set(members)
  if (!members.length) return en ? 'Choose at least one participant.' : '请至少选一位参与人'
  if (ids.size !== members.length || ids.has('')) {
    return en ? 'Check the list of participants.' : '请检查参与人列表是否正确、有无重复'
  }
  if (mode === 'items') {
    if (items?.some((it) => !nonnegative(it.price)))
      return en ? 'Check the item prices.' : '菜品价格格式不对'
    if (strict && items?.some((it) => !legal(it.price))) return precisionError
    if (!items?.some((it) => it.price > 0))
      return en ? 'Add at least one priced item.' : '请至少填一道菜和价格'
    if (
      items.some(
        (it) => new Set(it.members).size !== it.members.length || it.members.some((id) => !ids.has(id)),
      )
    ) {
      return en ? 'Check who shared each item.' : '请检查每道菜的分摊人'
    }
  } else if (mode === 'amount' || mode === 'ratio') {
    let sum = 0
    for (const id of members) {
      const value = values?.[id]
      if (!nonnegative(value)) {
        return en ? `Check the number for ${nameOf(id)}.` : `${nameOf(id)} 的数字格式不对`
      }
      if (strict && mode === 'amount' && !legal(value)) return precisionError
      sum += strict && mode === 'amount' ? units(value) : value
    }
    if (
      mode === 'amount' &&
      (strict
        ? sum > units(bill.amount)
        : sum - bill.amount > tolerance(sum, bill.amount, members.length))
    ) {
      return en ? 'Assigned amounts exceed the total.' : '指定金额的合计超过了总额'
    }
    if (mode === 'ratio' && !sum)
      return en ? 'Enter at least one positive weight.' : '请至少填写一个大于零的比例'
  } else if (mode !== 'equal') {
    return en ? 'Choose a valid split method.' : '请选择有效的分账方式'
  }
  if (
    strict &&
    Object.values(roundedSharesOf(bill)).reduce((sum, n) => sum + units(n), 0) !== units(bill.amount)
  ) {
    return en ? 'Check the allocated amounts.' : '请核对各人的分摊金额'
  }
  return null
}

function tolerance(a: number, b: number, count: number) {
  return Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b)) * (count + 1)
}

export function creditOf(payment: Payment, rate = payment.rate): { cur: Currency; amt: number } {
  if (payment.creditCurrency && payment.creditCurrency !== payment.currency) {
    const amt =
      payment.creditAmount ?? convert(payment.amount, payment.currency, payment.creditCurrency, rate)
    return { cur: payment.creditCurrency, amt }
  }
  return { cur: payment.currency, amt: payment.amount }
}

export function valueIn(f: Pick<Flow, 'amt' | 'cur' | 'rate'>, mode: Mode) {
  const cur = mode === 'split' ? f.cur : mode
  return { cur, amt: convert(f.amt, f.cur, cur, f.rate) }
}

/** Each flow is an increase in what "from" owes "to". Repayments reverse direction. */
export function flows(data: Transactions): Flow[] {
  const rateFor = resolver(data)
  const out: Flow[] = []
  for (const bill of data.bills) {
    const rate = rateFor(bill)
    const payers = payersOf(bill)
    const paid = payers.reduce((sum, p) => sum + p.amt, 0)
    if (!paid) continue
    const shares = Object.entries(sharesOf(bill))
    const strict = bill.split.rounding === 'minor'
    const portions =
      strict && payers.length > 1
        ? splitContributions(
            shares.map(([, value]) => value),
            payers.map((p) => p.amt),
            bill.currency,
          )
        : null
    for (const [i, [from, share]] of shares.entries()) {
      if (Math.abs(share) <= 1e-9) continue
      for (const [j, payer] of payers.entries()) {
        if (payer.id === from) continue
        const amt = strict ? (portions?.[i][j] ?? share) : (share * payer.amt) / paid
        if (Math.abs(amt) > 1e-9) {
          out.push({
            type: 'bill',
            ref: bill,
            date: bill.date,
            from,
            to: payer.id,
            cur: bill.currency,
            amt,
            rate,
          })
        }
      }
    }
  }
  for (const payment of data.payments) {
    if (payment.allocations) {
      // A confirmed group records actual transfers and their accounting entries separately.
      // Only its first row carries entries. Never charge the cash amounts a second time.
      for (const line of payment.allocations) {
        out.push({
          type: 'payment',
          ref: payment,
          date: payment.date,
          from: line.to,
          to: line.from,
          cur: line.currency,
          amt: line.amount,
          rate: line.rate,
        })
      }
      continue
    }
    const rate = rateFor(payment)
    out.push({
      type: 'payment',
      ref: payment,
      date: payment.date,
      from: payment.to,
      to: payment.from,
      ...creditOf(payment, rate),
      rate,
    })
  }
  return out
}

type Lot = { sign: 1 | -1; amt: number; rate: number }
type Queue = { lots: Lot[]; head: number }
type Pair = { a: string; b: string; queues: Record<Currency, Queue> }

// All surviving lots in one queue point in the same direction. Cross-currency repayments
// consume them at their original rates, oldest first. A cursor avoids repeated Array.shift().
function offset(queue: Queue, cur: Currency, paidIn: Currency, sign: Lot['sign'], left: number) {
  while (left > 1e-9 && queue.head < queue.lots.length) {
    const lot = queue.lots[queue.head]
    if (lot.sign === sign) break
    const cost = convert(lot.amt, cur, paidIn, lot.rate)
    const used = Math.min(left, cost)
    lot.amt -= convert(used, paidIn, cur, lot.rate)
    left -= used
    if (lot.amt <= 1e-7 || used >= cost - 1e-9) queue.head++
  }
  return left
}

function pairLots(data: Transactions) {
  const pairs = new Map<string, Pair>()
  // flows() emits all bills before all payments. The stable sort retains that order on ties.
  const ordered = flows(data).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))
  for (const f of ordered) {
    const [a, b] = f.from < f.to ? [f.from, f.to] : [f.to, f.from]
    const sign = f.from === a ? 1 : -1
    const key = a + '|' + b
    let pair = pairs.get(key)
    if (!pair) {
      pair = { a, b, queues: { JPY: { lots: [], head: 0 }, CNY: { lots: [], head: 0 } } }
      pairs.set(key, pair)
    }
    const { queues } = pair
    // Bills can only offset opposing bills in their own currency. Payments first clear
    // the requested currency, then the other one. Any overpayment creates a reverse debt.
    const allocated = f.type === 'payment' && f.ref.allocations !== undefined
    const paidIn = allocated ? f.cur : f.ref.currency
    const first = f.cur
    const available = f.type === 'bill' || allocated ? f.amt : f.ref.amount
    let left = offset(queues[first], first, paidIn, sign, available)
    if (f.type === 'payment' && !allocated && left > 1e-9) {
      const second = other[first]
      left = offset(queues[second], second, paidIn, sign, left)
    }
    if (left > 1e-9)
      queues[first].lots.push({ sign, amt: convert(left, paidIn, first, f.rate), rate: f.rate })
  }
  return pairs
}

/** Outstanding native balances and the effective rate of each surviving FIFO queue. */
export function outstanding(data: Transactions): SettlementAllocation[] {
  const result: SettlementAllocation[] = []
  for (const { a, b, queues } of pairLots(data).values()) {
    for (const currency of currencies) {
      const { lots, head } = queues[currency]
      let amount = 0
      let converted = 0
      for (let i = head; i < lots.length; i++) {
        const lot = lots[i]
        amount += lot.amt
        converted += convert(lot.amt, currency, other[currency], lot.rate)
      }
      if (isZero(amount, currency)) continue
      const forward = lots[head].sign > 0
      const rate = currency === 'JPY' ? converted / amount : amount / converted
      result.push({ from: forward ? a : b, to: forward ? b : a, currency, amount, rate })
    }
  }
  return result
}

function pairNet(data: Transactions, mode: Mode) {
  const balances = new Map<string, { a: string; b: string; net: Amounts }>()
  for (const [key, { a, b, queues }] of pairLots(data)) {
    const net: Amounts = {}
    for (const cur of currencies) {
      const { head, lots } = queues[cur]
      const target = mode === 'split' ? cur : mode
      let raw = 0
      let converted = 0
      for (let i = head; i < lots.length; i++) {
        const lot = lots[i]
        raw += lot.sign * lot.amt
        converted += lot.sign * convert(lot.amt, cur, target, lot.rate)
      }
      // A settled balance in the original denomination stays settled in converted views.
      if (!isZero(raw, cur)) net[target] = (net[target] ?? 0) + converted
    }
    balances.set(key, { a, b, net })
  }
  return balances
}

export function debtsPairwise(data: Transactions, mode: Mode): Debt[] {
  const result: Debt[] = []
  for (const { a, b, net } of pairNet(data, mode).values()) {
    for (const cur of currencies) {
      const amount = net[cur] ?? 0
      if (isZero(amount, cur)) continue
      result.push({ from: amount > 0 ? a : b, to: amount > 0 ? b : a, cur, amt: Math.abs(amount) })
    }
  }
  return result
}

/** Positive amounts mean A owes B. */
export function pairBalance(data: Transactions, a: string, b: string, mode: Mode): Amounts {
  const key = a < b ? a + '|' + b : b + '|' + a
  const pair = pairNet(data, mode).get(key)
  if (!pair) return {}
  return Object.fromEntries(
    Object.entries(pair.net).map(([cur, value]) => [cur, a === pair.a ? value : -value]),
  )
}

/** Positive amounts are receivables, negative ones are payables. */
export function netByMember(data: Transactions, mode: Mode): Record<string, Amounts> {
  const result = dictionary<Amounts>()
  function add(id: string, cur: Currency, amount: number) {
    const net = (result[id] ??= {})
    net[cur] = (net[cur] ?? 0) + amount
  }
  for (const { a, b, net } of pairNet(data, mode).values()) {
    for (const cur of currencies) {
      if (net[cur] !== undefined) {
        add(b, cur, net[cur])
        add(a, cur, -net[cur])
      }
    }
  }
  return result
}

/** Greedy, largest balances first, in the same order as the original ledger. */
export function debtsSimplified(data: Transactions, mode: Mode): Debt[] {
  const net = netByMember(data, mode)
  const result: Debt[] = []
  const targets: Currency[] = mode === 'split' ? currencies : [mode]
  for (const cur of targets) {
    const creditors: { id: string; amount: number }[] = []
    const debtors: typeof creditors = []
    for (const [id, amounts] of Object.entries(net)) {
      const balance = amounts[cur] ?? 0
      if (!Number.isFinite(balance) || isZero(balance, cur)) continue
      const group = balance > 0 ? creditors : debtors
      group.push({ id, amount: Math.abs(balance) })
    }
    for (const group of [creditors, debtors]) group.sort((a, b) => b.amount - a.amount)
    let i = 0
    let j = 0
    while (i < debtors.length && j < creditors.length) {
      const payer = debtors[i]
      const recipient = creditors[j]
      const amt = Math.min(payer.amount, recipient.amount)
      if (!isZero(amt, cur)) result.push({ from: payer.id, to: recipient.id, cur, amt })
      payer.amount -= amt
      recipient.amount -= amt
      if (isZero(payer.amount, cur)) i++
      if (isZero(recipient.amount, cur)) j++
    }
  }
  return result
}

export function pairHistory(data: Transactions, a: string, b: string, mode: Mode): HistoryFlow[] {
  return flows(data)
    .filter((f) => (f.from === a && f.to === b) || (f.from === b && f.to === a))
    .map((f): HistoryFlow => {
      const { cur, amt } = valueIn(f, mode)
      return { ...f, sign: f.from === a ? 1 : -1, vcur: cur, vamt: amt }
    })
    .sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0))
}

const blank = (): Totals => ({ JPY: 0, CNY: 0, toCNY: 0, toJPY: 0 })
const summary = (): Summary => ({ count: 0, amt: blank() })

function addAmount(amounts: Totals, cur: Currency, value: number, rate: number) {
  amounts[cur] += value
  amounts.toCNY += convert(value, cur, 'CNY', rate)
  amounts.toJPY += convert(value, cur, 'JPY', rate)
}

export function stats(data: Transactions, range: DateRange = {}): Stats {
  const rateFor = resolver(data)
  const per = dictionary<MemberStats>()
  const total = summary()
  const methods = dictionary<Summary>()
  const places = dictionary<Summary>()
  const person = (id: string) =>
    (per[id] ??= { paidCount: 0, joinCount: 0, paid: blank(), used: blank() })
  for (const bill of data.bills) {
    if (bill.kind === 'carry') continue
    if (range.from && bill.date < range.from) continue
    if (range.to && bill.date > range.to) continue

    const rate = rateFor(bill)
    const method = (methods[bill.method || '未记录'] ??= summary())
    const place = bill.title.trim()
    const groups = [total, method]
    if (place) groups.push((places[place] ??= summary()))
    for (const group of groups) {
      group.count++
      addAmount(group.amt, bill.currency, bill.amount, rate)
    }
    for (const { id, amt } of payersOf(bill)) {
      const p = person(id)
      p.paidCount++
      addAmount(p.paid, bill.currency, amt, rate)
    }
    for (const [id, value] of Object.entries(sharesOf(bill))) {
      const p = person(id)
      p.joinCount++
      addAmount(p.used, bill.currency, value, rate)
    }
  }
  return { per, total, methods, places }
}

export function monthly(data: Transactions, cur: Currency): Record<string, number> {
  const rateFor = resolver(data)
  const out = dictionary<number>()
  for (const bill of data.bills) {
    if (bill.kind === 'carry') continue
    const key = bill.date.slice(0, 7)
    out[key] = (out[key] ?? 0) + convert(bill.amount, bill.currency, cur, rateFor(bill))
  }
  return out
}
