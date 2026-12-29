import type { Bill, Ledger, Member, Payment } from '../types'
import { parseLedger } from '../validation'
import { concurrentDuplicates, equal, includesRestore, project, reconcile, sameLedger } from './changes'
import { language, tr } from './config'
import { type Book, remoteDocument } from './documents'

export type PendingChoice = 'local' | 'remote'
export interface PendingConflict {
  id: string
  kind: 'bill' | 'payment' | 'member' | 'methods' | 'settlement' | 'import'
  title: string
  local: string
  remote: string
  allowLocal: boolean
  reason: string
}
export interface PendingReview {
  pending: number
  conflicts: PendingConflict[]
}

type Table = 'members' | 'bills' | 'payments'
type Row = Member | Bill | Payment
type Decision = {
  description: PendingConflict
  apply: (ledger: Ledger) => void
}

const names = (doc: Ledger) => new Map(doc.members.map((member) => [member.id, member.name]))
function description(row: Row | undefined, people: Map<string, string>) {
  if (!row) return tr('已删除', 'Deleted')
  const who = (id: string) => people.get(id) || id
  const join = (parts: (string | undefined | false)[]) => parts.filter(Boolean).join(' · ')
  if ('short' in row) {
    return join([
      row.name,
      row.short,
      row.inactive ? tr('已隐藏', 'Hidden') : tr('显示', 'Visible'),
      row.avatar && tr('有头像', 'Avatar'),
      ...Object.keys(row.qr || {}),
    ])
  }
  const amount = row.amount.toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' ' + row.currency
  const common = [row.date, amount, row.method, row.rate ? '1 JPY = ' + row.rate + ' CNY' : '', row.note]
  if ('from' in row) return join([who(row.from) + ' → ' + who(row.to), ...common, row.creditCurrency])
  const payers = row.payers?.map((p) => who(p.id) + ' ' + p.amount).join(' / ') || who(row.payer)
  const values = row.split.values ?? {}
  const participants = row.split.members.map(
    (id) => who(id) + (values[id] === undefined ? '' : ' ' + values[id]),
  )
  const mode = {
    equal: tr('均分', 'Equal'),
    amount: tr('指定金额', 'Amounts'),
    ratio: tr('按比例', 'Ratio'),
    items: tr('按菜', 'Items'),
  }[row.split.mode]
  return join([
    row.title,
    row.meal,
    ...common,
    tr('付款人 ', 'Paid by ') + payers,
    mode + ' ' + participants.join(' / '),
    row.photos?.length ? tr('小票 ', 'Receipts ') + row.photos.length : '',
  ])
}

function dependsOn(row: Bill | Payment): string[] {
  if ('from' in row) return [row.from, row.to, ...(row.allocations ?? []).flatMap((a) => [a.from, a.to])]
  return [row.payer, ...(row.payers ?? []).map((payer) => payer.id), ...row.split.members]
}

function byId(rows: Row[]) {
  return new Map(rows.map((row) => [row.id, row]))
}

function setRow<T extends Row>(rows: T[], current: T[], id: string) {
  const latest = current.find((row) => row.id === id)
  if (!latest) return rows.filter((row) => row.id !== id)
  if (rows.some((row) => row.id === id)) return rows.map((row) => (row.id === id ? latest : row))
  return [...rows, latest]
}

// The public review contains only readable descriptions. The returned closure
// retains exact row versions for choosing sides, not values copied from the UI.
export function inspect(book: Book, current: Ledger) {
  const { base, pending } = book
  const target = remoteDocument(project(base, pending), book.media)
  const duplicates = concurrentDuplicates(base, target, current)
  const localNames = names(target),
    remoteNames = names(current)
  const decisions: Decision[] = []
  const remoteChanged = !sameLedger(base, current) && !sameLedger(target, current)
  if (remoteChanged && pending.some((item) => !item.selective && includesRestore(item.op))) {
    decisions.push({
      description: {
        kind: 'import',
        id: 'import',
        title: tr('恢复备份期间账本有更新', 'Ledger changed during restore'),
        local: tr('覆盖全部记录', 'Overwrite all records'),
        remote: tr(
          '保留远端新增记录，按条合并其余修改',
          'Keep new remote records and merge individual changes',
        ),
        allowLocal: false,
        reason: tr(
          '不能覆盖其他人后来的修改。请逐条核对冲突。',
          'A full restore would overwrite later edits. Review the individual changes.',
        ),
      },
      apply: () => {},
    })
  }

  const cashChanged = !equal(base.bills, current.bills) || !equal(base.payments, current.payments)
  const groups = new Set(
    [...base.payments, ...target.payments].map((p) => p.settlementGroup).filter(Boolean),
  )
  if (cashChanged)
    for (const id of groups) {
      const match = (row: Payment) => row.settlementGroup === id
      const before = base.payments.filter(match),
        after = target.payments.filter(match),
        latest = current.payments.filter(match)
      if (equal(before, after) || equal(after, latest) || (!after.length && equal(before, latest)))
        continue
      decisions.push({
        description: {
          id: 'settlement:' + id,
          kind: 'settlement',
          allowLocal: false,
          title: tr('结清清单已过期', 'Outdated settlement'),
          local: after.length
            ? after.map((p) => description(p, localNames)).join(' / ')
            : tr('已删除', 'Deleted'),
          remote: tr(
            '保留最新流水，之后重新核对结清',
            'Keep latest entries and settle again after review',
          ),
          reason: tr(
            '结清所依据的账目或还款有变化，不能重复冲抵。',
            'Underlying balances changed. This settlement cannot be reapplied.',
          ),
        },
        apply: (ledger) => {
          ledger.payments = [...ledger.payments.filter((row) => !match(row)), ...latest]
        },
      })
    }

  // When a member was removed concurrently, show both the changed dependent
  // entry and the membership choice. Invalid combinations never reach storage.
  const neededHere = new Set<string>(),
    neededThere = new Set<string>()
  const originalMembers = names(base)
  for (const key of ['bills', 'payments'] as const) {
    const old = byId(base[key])
    for (const row of target[key])
      if (!equal(old.get(row.id), row)) {
        for (const id of dependsOn(row))
          if (originalMembers.has(id) && !remoteNames.has(id)) neededHere.add(id)
      }
    for (const row of current[key])
      if (!equal(old.get(row.id), row)) {
        for (const id of dependsOn(row))
          if (originalMembers.has(id) && !localNames.has(id)) neededThere.add(id)
      }
  }

  const labels = {
    members: tr('成员', 'Member'),
    bills: tr('账目', 'Bill'),
    payments: tr('还款', 'Payment'),
  }
  const tables: Table[] = ['members', 'bills', 'payments']
  for (const key of tables) {
    const prior = byId(base[key]),
      local = byId(target[key]),
      remote = byId(current[key])
    for (const id of new Set([...prior.keys(), ...local.keys()])) {
      const before = prior.get(id),
        after = local.get(id),
        latest = remote.get(id)
      const duplicate = duplicates.get(key + ':' + id)
      if (equal(after, latest)) continue
      if (
        key === 'payments' &&
        [before, after].some((row) => row && 'settlementGroup' in row && row.settlementGroup)
      )
        continue
      const dependent =
        key === 'members'
          ? neededHere.has(id) || neededThere.has(id)
          : after &&
            !('short' in after) &&
            !equal(before, after) &&
            dependsOn(after).some((person) => neededHere.has(person))
      if (!dependent && !duplicate && (equal(before, after) || equal(before, latest))) continue
      const sample = after ?? latest ?? before!
      const label =
        'short' in sample ? sample.name : 'title' in sample ? sample.title || sample.date : sample.date
      const localText =
        (duplicate ? tr('两笔都保留 · ', 'Keep both · ') : '') + description(after, localNames)
      const remoteText =
        (duplicate ? tr('只保留这笔 · ', 'Keep only this entry · ') : '') +
        description(duplicate ?? latest, remoteNames)
      decisions.push({
        description: {
          id: key + ':' + id,
          kind: key === 'members' ? 'member' : key === 'bills' ? 'bill' : 'payment',
          title: labels[key] + ' · ' + label,
          local: localText,
          remote: remoteText,
          allowLocal: !(key === 'members' && neededThere.has(id)),
          reason: duplicate
            ? tr(
                '另一个人也记了同日同额的账，可能重复。',
                'Someone else added a similar entry on the same day.',
              )
            : dependent
              ? tr(
                  '流水使用了另一方删除的成员。保留流水时也要保留关联成员。',
                  'A referenced member was removed. Keep the member with the entry.',
                )
              : localText === remoteText
                ? tr(
                    '分摊细节、附件或其他字段有差异，建议先备份。',
                    'Details or attachments differ. Back up before choosing.',
                  )
                : tr('两边修改了同一条记录。', 'The same record changed on both sides.'),
        },
        apply: (ledger) => {
          if (key === 'members') ledger.members = setRow(ledger.members, current.members, id)
          if (key === 'bills') ledger.bills = setRow(ledger.bills, current.bills, id)
          if (key === 'payments') ledger.payments = setRow(ledger.payments, current.payments, id)
        },
      })
    }
  }
  if (
    !equal(base.methods, current.methods) &&
    !equal(base.methods, target.methods) &&
    !equal(current.methods, target.methods)
  ) {
    decisions.push({
      description: {
        id: 'methods',
        kind: 'methods',
        title: tr('支付方式', 'Payment methods'),
        local: target.methods.join(' / ') || tr('已清空', 'Cleared'),
        remote: current.methods.join(' / ') || tr('已清空', 'Cleared'),
        allowLocal: true,
        reason: tr('两边更改了支付方式列表。', 'The payment method list changed on both sides.'),
      },
      apply: (ledger) => {
        ledger.methods = current.methods
      },
    })
  }

  const review: PendingReview = {
    pending: pending.length,
    conflicts: decisions.map((decision) => ({ ...decision.description })),
  }
  function resolve(choices: Record<string, PendingChoice>) {
    const before = { ...base },
      after = { ...target }
    for (const { description: row, apply } of decisions) {
      const choice = choices[row.id]
      if (choice !== 'remote' && !(choice === 'local' && row.allowLocal)) {
        throw new Error(tr('请逐项确认要保留的版本。', 'Choose a valid version for each conflict.'))
      }
      // Keeping the remote side makes that row identical to the desired
      // result. Keeping local explicitly accepts the reviewed remote version
      // as the new comparison point for this one row.
      apply(choice === 'remote' ? after : before)
    }
    const confirmed = new Set([...duplicates.keys()].filter((id) => choices[id] === 'local'))
    return parseLedger(reconcile(before, after, current, false, confirmed), language())
  }
  return { review, resolve }
}
