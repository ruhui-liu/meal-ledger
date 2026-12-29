import { apportion, convert, isLedgerDate, isZero, minorUnits, outstanding, roundCur } from './calc'
import type { Debt } from './calc'
import type { Currency, Language, Ledger, Mode, Payment, SettlementAllocation } from './types'

export type SettlementTarget =
  | { kind: 'debt'; from: string; to: string; currency: Currency; mode: Mode }
  | { kind: 'pair'; a: string; b: string; mode: Mode }
  | { kind: 'all'; mode: Mode; simplified?: boolean }

export interface SettlementPlan {
  target: SettlementTarget
  /** Actual cash transfers, rounded to whole yen or cents. */
  transfers: Debt[]
  /** Debts being discharged by agreement, in their exact original currencies. */
  allocations: SettlementAllocation[]
  /** The last ledger date. On this date a new settlement comes after existing entries. */
  minDate: string
}

export interface SettlementOptions {
  date: string
  createdBy?: string
  method?: string
  note?: string
  lang?: Language
}

type Data = Pick<Ledger, 'bills' | 'payments'>
type Account = { id: string; units: number }

const targets = (mode: Mode): Currency[] => (mode === 'split' ? ['JPY', 'CNY'] : [mode])
const major = (units: number, cur: Currency) => (cur === 'JPY' ? units : units / 100)

/** Aggregate only after converting each residual at the effective rate of its own lots. */
function pairDebts(allocations: SettlementAllocation[], mode: Mode): Debt[] {
  const net = new Map<string, Debt>()
  for (const line of allocations) {
    const cur = mode === 'split' ? line.currency : mode
    const forward = line.from < line.to
    const a = forward ? line.from : line.to
    const b = forward ? line.to : line.from
    const key = [a, b, cur].join('|')
    const pair = net.get(key) ?? { from: a, to: b, cur, amt: 0 }
    const amount = convert(line.amount, line.currency, cur, line.rate)
    pair.amt += forward ? amount : -amount
    net.set(key, pair)
  }
  return [...net.values()].map((d) => (d.amt >= 0 ? d : { ...d, from: d.to, to: d.from, amt: -d.amt }))
}

/** Round the two sides to the same total before pairing them. Rounding individual
 * transfers independently could leave someone a cent short or charge them an extra yen. */
function accountsFor(pairs: Debt[], cur: Currency): Account[] {
  const balances = new Map<string, number>()
  for (const pair of pairs) {
    if (pair.cur !== cur) continue
    balances.set(pair.to, (balances.get(pair.to) ?? 0) + pair.amt)
    balances.set(pair.from, (balances.get(pair.from) ?? 0) - pair.amt)
  }
  const entries = [...balances]
  const total = entries.reduce((sum, [, value]) => sum + Math.max(0, value), 0)
  const result: Account[] = []
  for (const sign of [1, -1]) {
    const group = entries.filter(([, value]) => value * sign > 0)
    const amounts = apportion(
      group.map(([, value]) => value * sign),
      total,
      cur,
    )
    group.forEach(([id], i) => {
      const units = minorUnits(amounts[i], cur)
      if (units > 0) result.push({ id, units: sign * units })
    })
  }
  return result
}

function greedy(accounts: Account[], cur: Currency) {
  const creditors = accounts
    .filter((a) => a.units > 0)
    .map((a) => ({ ...a }))
    .sort((a, b) => b.units - a.units)
  const debtors = accounts
    .filter((a) => a.units < 0)
    .map((a) => ({ ...a }))
    .sort((a, b) => a.units - b.units)
  const transfers: Debt[] = []
  let i = 0
  let j = 0
  while (i < debtors.length && j < creditors.length) {
    const payer = debtors[i]
    const recipient = creditors[j]
    const units = Math.min(-payer.units, recipient.units)
    transfers.push({ from: payer.id, to: recipient.id, cur, amt: major(units, cur) })
    payer.units += units
    recipient.units -= units
    if (payer.units === 0) i++
    if (recipient.units === 0) j++
  }
  return transfers
}

/**
 * Each independently balanced group of k people needs at most k − 1 transfers.
 * For small ledgers maximize the number of such groups using zero-sum prefixes
 * of a permutation. Bound the work to 2^14 subsets. Keep the familiar greedy
 * matching whenever the lower bound is met or there is no strict improvement.
 */
function simplifiedTransfers(accounts: Account[], cur: Currency): Debt[] {
  const fallback = greedy(accounts, cur)
  const n = accounts.length
  const owed = accounts.filter((account) => account.units > 0).length
  if (n > 14 || fallback.length <= Math.max(owed, n - owed)) return fallback

  const limit = 1 << n
  const sums = new Float64Array(limit)
  const groups = new Uint8Array(limit)
  const previous = new Uint8Array(limit)
  for (let mask = 1; mask < limit; mask++) {
    const first = mask & -mask
    sums[mask] = sums[mask ^ first] + accounts[31 - Math.clz32(first)].units
    let best = -1
    for (let bits = mask; bits; bits &= bits - 1) {
      const bit = bits & -bits
      const count = groups[mask ^ bit]
      if (count > best) {
        best = count
        previous[mask] = 31 - Math.clz32(bit)
      }
    }
    groups[mask] = best + Number(sums[mask] === 0)
  }
  if (sums[limit - 1] !== 0 || n - groups[limit - 1] >= fallback.length) return fallback

  let mask = limit - 1
  let segment: Account[] = []
  const result: Debt[] = []
  while (mask) {
    const index = previous[mask]
    segment.push(accounts[index])
    mask ^= 1 << index
    if (sums[mask] === 0) {
      result.push(...greedy(segment, cur))
      segment = []
    }
  }
  return result
}

function transfersFor(allocations: SettlementAllocation[], mode: Mode, simplified: boolean) {
  const pairs = pairDebts(allocations, mode)
  if (simplified)
    return targets(mode).flatMap((cur) => simplifiedTransfers(accountsFor(pairs, cur), cur))
  return pairs.filter((d) => !isZero(d.amt, d.cur)).map((d) => ({ ...d, amt: roundCur(d.amt, d.cur) }))
}

export function settlementTransfers(data: Data, mode: Mode, simplified = false): Debt[] {
  return transfersFor(outstanding(data), mode, simplified)
}

export function planSettlement(data: Data, target: SettlementTarget): SettlementPlan {
  let minDate = ''
  for (const record of [...data.bills, ...data.payments]) {
    if (record.date > minDate) minDate = record.date
  }
  const allocations = outstanding(data).filter((line) => {
    if (target.kind === 'all') return true
    const a = target.kind === 'pair' ? target.a : target.from
    const b = target.kind === 'pair' ? target.b : target.to
    if (target.kind === 'debt' && target.mode === 'split') {
      return line.from === a && line.to === b && line.currency === target.currency
    }
    return (line.from === a && line.to === b) || (line.from === b && line.to === a)
  })
  const simplified = target.kind === 'all' && !!target.simplified
  const transfers = transfersFor(allocations, target.mode, simplified)
  if (
    target.kind === 'debt' &&
    !transfers.some((d) => d.from === target.from && d.to === target.to && d.cur === target.currency)
  )
    return { target, transfers: [], allocations: [], minDate }
  return { target, transfers, allocations, minDate }
}

function groupId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  return 'st_' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Recompute immediately before saving. The returned rows must be committed or undone atomically. */
export function settlementPayments(
  data: Data,
  plan: SettlementPlan,
  options: SettlementOptions,
): Payment[] {
  const en = options.lang === 'en'
  const current = planSettlement(data, plan.target)
  if (
    !current.allocations.length ||
    current.minDate !== plan.minDate ||
    JSON.stringify(current.allocations) !== JSON.stringify(plan.allocations) ||
    JSON.stringify(current.transfers) !== JSON.stringify(plan.transfers)
  ) {
    throw new Error(
      en ? 'Balances changed. Review the settlement again.' : '余额有变化，请重新核对结算清单',
    )
  }
  if (!isLedgerDate(options.date) || options.date < current.minDate) {
    throw new Error(
      en
        ? `Choose a settlement date on or after ${current.minDate}.`
        : `结算日期不能早于最后一笔账目（${current.minDate}）`,
    )
  }

  const { allocations, target, transfers } = current
  const first = allocations[0]
  // A closed cycle can have nonzero pair balances with no cash needed. Keep an explicit
  // zero-cash reconciliation so the group can still be inspected and reversed.
  const rows: Debt[] = transfers.length
    ? transfers
    : [
        {
          from: first.from,
          to: first.to,
          cur: target.mode === 'split' ? first.currency : target.mode,
          amt: 0,
        },
      ]
  const now = new Date().toISOString()
  const group = groupId()
  const result = rows.map((transfer, index): Payment => ({
    id: 'p_' + group + '_' + index,
    date: options.date,
    from: transfer.from,
    to: transfer.to,
    amount: transfer.amt,
    currency: transfer.cur,
    method: transfer.amt ? (options.method ?? '') : '',
    note:
      options.note ??
      (transfer.amt ? (en ? 'Settlement' : '结清') : en ? 'Netting only' : '仅冲抵，无需转账'),
    createdBy: options.createdBy ?? '',
    createdAt: now,
    updatedAt: now,
    settlementGroup: group,
    settlementSize: rows.length,
    settlementMode: target.mode,
    settlementSimplified: target.kind === 'all' && !!target.simplified,
    allocations: index === 0 ? allocations : [],
  }))
  if (!validSettlementGroup(result)) {
    throw new Error(en ? 'Unable to balance settlement amounts.' : '无法核对结算金额，请检查原始账目')
  }
  return result
}

/**
 * Validate against the immutable allocation snapshot, independent of today's rate table
 * or subsequent corrections to older bills. Missing or edited group rows are rejected.
 * Call after validating individual payments and their allocation fields.
 */
export function validSettlementGroup(rows: Payment[]): boolean {
  const leader = rows.find((p) => p.allocations?.length)
  const mode = leader?.settlementMode
  if (!leader?.settlementGroup || !leader.allocations || !mode || leader.settlementSize !== rows.length)
    return false
  if (
    rows.some(
      (p) =>
        p.settlementGroup !== leader.settlementGroup ||
        p.settlementSize !== rows.length ||
        p.settlementMode !== mode ||
        p.settlementSimplified !== leader.settlementSimplified ||
        p.date !== leader.date ||
        !p.allocations ||
        (p !== leader && p.allocations.length) ||
        p.creditCurrency !== undefined ||
        p.creditAmount !== undefined ||
        !Number.isSafeInteger(minorUnits(p.amount, p.currency)) ||
        roundCur(p.amount, p.currency) !== p.amount,
    )
  )
    return false

  const pairs = pairDebts(leader.allocations, mode)
  const noCash = rows.length === 1 && leader.amount === 0
  if (noCash) {
    const first = leader.allocations[0]
    if (
      leader.from !== first.from ||
      leader.to !== first.to ||
      leader.method ||
      leader.currency !== (mode === 'split' ? first.currency : mode)
    )
      return false
  }
  const actual = noCash ? [] : rows
  if (actual.some((p) => p.amount <= 0 || (mode !== 'split' && p.currency !== mode))) return false
  if (!leader.settlementSimplified) {
    const expected = new Map<string, number>()
    for (const pair of pairs) {
      const value = roundCur(pair.amt, pair.cur)
      if (value) expected.set([pair.from, pair.to, pair.cur].join('|'), value)
    }
    for (const p of actual) {
      const key = [p.from, p.to, p.currency].join('|')
      if (expected.get(key) !== p.amount) return false
      expected.delete(key)
    }
    return !expected.size
  }

  // Different routing algorithms can produce equally valid transfers. Only the totals
  // charged and paid per person must match the agreed, balanced plan.
  for (const cur of targets(mode)) {
    const accounts = accountsFor(pairs, cur)
    const unpaid = new Map(accounts.map((a) => [a.id, a.units]))
    for (const p of actual) {
      if (p.currency !== cur) continue
      const units = minorUnits(p.amount, cur)
      const from = unpaid.get(p.from) ?? 0
      const to = unpaid.get(p.to) ?? 0
      if (from > -units || to < units) return false
      unpaid.set(p.from, from + units)
      unpaid.set(p.to, to - units)
    }
    if ([...unpaid.values()].some((amount) => amount !== 0)) return false
  }
  return true
}
