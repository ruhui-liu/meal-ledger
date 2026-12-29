import type { Bill, Ledger, Member, Operation, Payment } from '../types'
import { parseLedger } from '../validation'
import { language, randomId, tr } from './config'

export interface HistoryEntry {
  sha: string
  parent: string | null
  message: string
  date: string
  author: string
  source?: string
}

export interface Pending {
  op: Operation
  msg: string
  at: string
  /** Undo and reviewed merges can rebase unrelated subsequent edits. */
  selective?: boolean
}

export const DEFAULT_METHODS = ['现金', '刷卡', '支付宝', '微信支付', 'PayPay', '其他']
export const emptyData = (): Ledger => ({
  version: 1,
  members: [],
  methods: [...DEFAULT_METHODS],
  bills: [],
  payments: [],
})

const put = <T extends { id: string }>(list: T[], item: T): T[] =>
  list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]

export function applyOp(data: Ledger, op: Operation): Ledger {
  switch (op.t) {
    case 'putBill':
      return { ...data, bills: put(data.bills, op.v) }
    case 'putPayment':
      return { ...data, payments: put(data.payments, op.v) }
    case 'putMember':
      return { ...data, members: put(data.members, op.v) }
    case 'delBill':
      return { ...data, bills: data.bills.filter((x) => x.id !== op.id) }
    case 'delPayment':
      return { ...data, payments: data.payments.filter((x) => x.id !== op.id) }
    case 'delMember':
      return { ...data, members: data.members.filter((x) => x.id !== op.id) }
    case 'setMethods':
      return { ...data, methods: op.v }
    case 'replaceAll':
      return op.v
    case 'batch':
      return op.ops.reduce(applyOp, data)
    default:
      throw new Error(tr('账本操作格式错误', 'Invalid ledger operation'))
  }
}

export function project(base: Ledger, queue: Pending[]) {
  if (!queue.length) return base
  return parseLedger(
    queue.reduce((d, item) => applyOp(d, item.op), base),
    language(),
  )
}

export function includesRestore(op: Operation): boolean {
  return op.t === 'replaceAll' || (op.t === 'batch' && op.ops.some(includesRestore))
}

// JSON equality independent of object key order. Array order matters, including
// same-day payments which are applied in their original order.
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]))
    )
  }
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>
  const keys = Object.keys(left).filter((key) => left[key] !== undefined)
  return (
    keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
    keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
  )
}

export const sameLedger = (a: Ledger, b: Ledger) =>
  equal({ ...a, updatedAt: undefined }, { ...b, updatedAt: undefined })

export class SyncConflict extends Error {}

// Two people can enter the same meal offline with different IDs. Compare only
// *concurrent additions*, so a known repeat that was confirmed is never blocked.
export function concurrentDuplicates(base: Ledger, target: Ledger, current: Ledger) {
  const matches = new Map<string, Bill | Payment>()
  const signature = (entry: Bill | Payment) => {
    const fields = [entry.date, entry.currency, entry.amount]
    if ('from' in entry) {
      if (entry.settlementGroup) return ''
      return JSON.stringify([...fields, entry.from, entry.to, entry.creditCurrency ?? entry.currency])
    }
    const title = entry.title.replace(/\s+/g, '').toLowerCase()
    if (entry.kind === 'carry' || !title) return ''
    const payers = entry.payers?.length
      ? entry.payers.map((row) => [row.id, row.amount]).sort()
      : [[entry.payer, entry.amount]]
    return JSON.stringify([...fields, entry.meal, title, payers, [...entry.split.members].sort()])
  }
  for (const key of ['bills', 'payments'] as const) {
    const old = new Set(base[key].map((row) => row.id))
    const here = new Set(target[key].map((row) => row.id))
    const there = new Set(current[key].map((row) => row.id))
    const other = new Map<string, Bill | Payment>()
    for (const row of current[key]) {
      if (!old.has(row.id) && !here.has(row.id)) other.set(signature(row), row)
    }
    if (!other.size) continue
    for (const row of target[key]) {
      if (old.has(row.id) || there.has(row.id)) continue
      const value = signature(row)
      if (value && other.has(value)) matches.set(key + ':' + row.id, other.get(value)!)
    }
  }
  return matches
}

const conflict = () =>
  new SyncConflict(
    tr(
      '同一条记录已有其他修改。请先导出本机备份，核对后再处理冲突。',
      'The same record changed elsewhere. Export a local backup before resolving this conflict.',
    ),
  )

// Merge on stable row IDs, never on array positions. Concurrent edits to the
// same row require review. Identical retries (e.g. a lost PUT response) are safe.
function mergeRows<T extends { id: string }>(base: T[], target: T[], current: T[]): T[] {
  if (equal(base, target)) return current
  if (equal(base, current) || equal(target, current)) return target
  const before = new Map(base.map((x) => [x.id, x]))
  const after = new Map(target.map((x) => [x.id, x]))
  const latest = new Map(current.map((x) => [x.id, x]))
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(id),
      to = after.get(id),
      now = latest.get(id)
    if (equal(from, to) || equal(now, to)) continue
    if (!equal(from, now)) throw conflict()
    if (to) latest.set(id, to)
    else latest.delete(id)
  }
  // Restore removed rows before the next remaining neighbour on undo.
  const positions = new Map(current.map((row, i) => [row.id, i]))
  let index = current.length
  const insert = new Map<number, T[]>()
  for (let i = target.length - 1; i >= 0; i--) {
    const row = target[i]
    if (!latest.has(row.id)) continue
    const position = positions.get(row.id)
    if (position !== undefined) index = position
    else {
      if (!insert.has(index)) insert.set(index, [])
      insert.get(index)!.push(row)
    }
  }
  const result: T[] = []
  for (let i = 0; i <= current.length; i++) {
    const additions = insert.get(i)
    if (additions) result.push(...additions.reverse())
    const row = latest.get(current[i]?.id)
    if (row) result.push(row)
  }
  return result
}

export function reconcile(
  base: Ledger,
  target: Ledger,
  current: Ledger,
  replace = false,
  confirmed?: Set<string>,
): Ledger {
  if (sameLedger(current, target)) return current
  if (sameLedger(current, base)) return target
  if (replace) throw conflict()
  // Settlements depend on *all* prior cash flows. Two devices may calculate
  // an identical payoff but generate independent IDs. Do not add both.
  const grouped = target.payments.filter((row) => row.settlementGroup)
  if (grouped.length && (!equal(base.bills, current.bills) || !equal(base.payments, current.payments))) {
    const previous = new Map(base.payments.map((row) => [row.id, row]))
    const latest = new Map(current.payments.map((row) => [row.id, row]))
    if (grouped.some((row) => !equal(previous.get(row.id), row) && !equal(latest.get(row.id), row))) {
      throw new SyncConflict(
        tr(
          '账目或还款已变更。请核对最新记录后重新结清。',
          'Bills or payments changed. Review the latest entries before settling again.',
        ),
      )
    }
  }
  for (const key of concurrentDuplicates(base, target, current).keys()) {
    if (!confirmed?.has(key))
      throw new SyncConflict(
        tr(
          '另一台设备可能已经记了同一笔，请先核对。',
          'Another device may have recorded the same entry. Review it first.',
        ),
      )
  }
  let methods = current.methods
  if (!equal(base.methods, target.methods)) {
    if (!equal(current.methods, base.methods) && !equal(current.methods, target.methods))
      throw conflict()
    methods = target.methods
  }
  return parseLedger(
    {
      ...current,
      methods,
      members: mergeRows(base.members, target.members, current.members),
      bills: mergeRows(base.bills, target.bills, current.bills),
      payments: mergeRows(base.payments, target.payments, current.payments),
    },
    language(),
  )
}

// Store changed rows only. Unchanged IDs preserve exact ordering without
// repeating every receipt, avatar and QR code in all forty undo slots.
type Prior = Omit<Ledger, 'bills' | 'payments' | 'members'> & {
  bills: (Bill | string)[]
  payments: (Payment | string)[]
  members: (Member | string)[]
}
export interface Revision {
  info: HistoryEntry
  prior: Prior
}

function compact<T extends { id: string }>(rows: T[], next: T[]) {
  const byId = new Map(next.map((row) => [row.id, row]))
  return rows.map((row) => (equal(row, byId.get(row.id)) ? row.id : row))
}

export function revision(
  before: Ledger,
  next: Ledger,
  previous: Revision[],
  message: string,
  author: string,
): Revision[] {
  const prior = {
    ...before,
    bills: compact(before.bills, next.bills),
    payments: compact(before.payments, next.payments),
    members: compact(before.members, next.members),
  }
  const info = {
    sha: randomId(),
    parent: previous[0]?.info.sha ?? randomId(),
    message,
    date: new Date().toISOString(),
    author,
  }
  return [{ info, prior }, ...previous.slice(0, 39)]
}

function expand<T extends { id: string }>(rows: (T | string)[], next: T[]) {
  const byId = new Map(next.map((row) => [row.id, row]))
  return rows.map((row) => (typeof row === 'string' ? byId.get(row) : row))
}

export function snapshotAt(current: Ledger, entries: Revision[], sha: string): Ledger {
  let result = current
  for (const { info, prior } of entries) {
    if (info.sha === sha) return result
    result = parseLedger(
      {
        ...prior,
        bills: expand(prior.bills, result.bills),
        payments: expand(prior.payments, result.payments),
        members: expand(prior.members, result.members),
      },
      language(),
    )
    if (info.parent === sha) return result
  }
  throw new Error(
    tr('这条历史记录已过期，请刷新。', 'History entry expired. Refresh to see recent changes.'),
  )
}
