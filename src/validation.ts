import { billError, isValidRate, isZero, paymentError } from './calc'
import { validSettlementGroup } from './settlement'
import type { Bill, Entry, Language, Ledger, Member, Payment, Split } from './types'

const inherited = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype'])
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype'])
const defaultMethods = ['现金', '刷卡', '支付宝', '微信支付', 'PayPay', '其他']

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !inherited.has(value)
}

type Folder = 'qr' | 'receipts'

/** A reference must resolve inside the ledger's media directory or be an inline raster image. */
export function isSafeImage(value: unknown, folder?: Folder): value is string {
  if (typeof value !== 'string') return false
  if (/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(value)) return true
  const match = /^media\/(qr|receipts)\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.exec(value)
  return !!match && (!folder || match[1] === folder)
}

type Row = Record<string, unknown>

/**
 * Validate the whole backup before any state is replaced. Preserve extension fields such as
 * rateDate, old rate sources and the fractional JPY amounts from the Excel opening balances.
 */
export function parseLedger(input: unknown, lang: Language = 'zh'): Ledger {
  const tr = (zh: string, en: string) => (lang === 'en' ? en : zh)
  function check(value: unknown, path: string, message?: string): asserts value {
    if (!value)
      throw new Error(path + ' · ' + (message || tr('账本格式不正确', 'Invalid ledger format.')))
  }
  function safeTree(value: unknown, depth = 0) {
    if (typeof value === 'number')
      check(Number.isFinite(value), 'JSON', tr('含有无效数字', 'Invalid number.'))
    if (value == null || typeof value !== 'object') {
      check(
        typeof value !== 'bigint' && typeof value !== 'function' && typeof value !== 'symbol',
        'JSON',
      )
      return
    }
    check(depth < 32, 'JSON', tr('数据嵌套过深', 'Data is nested too deeply.'))
    if (Array.isArray(value)) {
      for (const item of value) safeTree(item, depth + 1)
      return
    }
    const proto = Object.getPrototypeOf(value)
    check(proto === Object.prototype || proto === null, 'JSON')
    for (const [key, item] of Object.entries(value)) {
      check(!unsafeKeys.has(key), 'JSON', tr('含有不安全的字段', 'Unsafe property in ledger.'))
      safeTree(item, depth + 1)
    }
  }
  function row(value: unknown, path: string): Row {
    check(value && typeof value === 'object' && !Array.isArray(value), path)
    return value as Row
  }
  function list(value: unknown, path: string): unknown[] {
    check(Array.isArray(value), path, tr('应为列表', 'Expected a list.'))
    return value
  }
  function string(value: unknown, path: string) {
    check(typeof value === 'string', path, tr('应为文本', 'Expected text.'))
    return value
  }
  function optionalText(value: unknown, path: string, fallback = '') {
    return value === undefined ? fallback : string(value, path)
  }
  function numeric(value: unknown, path: string) {
    check(
      typeof value === 'number' && Number.isFinite(value),
      path,
      tr('应为有效数字', 'Expected a number.'),
    )
    return value
  }
  function id(value: unknown, path: string) {
    check(isSafeId(value), path, tr('编号无效', 'Invalid ID.'))
    return value
  }
  function unique(value: unknown, path: string, ids: Set<string>) {
    const key = id(value, path)
    check(!ids.has(key), path, tr('编号重复', 'Duplicate ID.'))
    ids.add(key)
    return key
  }
  function timestamps(r: Row, path: string) {
    for (const key of ['createdAt', 'updatedAt']) {
      if (r[key] !== undefined) {
        const value = string(r[key], path + '.' + key)
        check(Number.isFinite(Date.parse(value)), path + '.' + key, tr('时间无效', 'Invalid timestamp.'))
      }
    }
  }

  safeTree(input)
  const source = row(input, 'JSON')
  check(
    source.version === undefined || source.version === 1,
    'version',
    tr('不支持此账本版本', 'Unsupported ledger version.'),
  )
  timestamps(source, 'ledger')
  const memberIds = new Set<string>()
  const entryIds = new Set<string>()
  const members = list(source.members, 'members').map((value, i): Member => {
    const path = `members[${i}]`
    const r = row(value, path)
    const name = string(r.name, path + '.name')
    check(name.trim(), path + '.name', tr('成员名称不能为空', 'Member name is required.'))
    const short = optionalText(r.short, path + '.short', [...name].slice(0, 2).join(''))
    if (r.inactive !== undefined) check(typeof r.inactive === 'boolean', path + '.inactive')
    if (r.color !== undefined) {
      check(
        /^#(?:[a-fA-F\d]{3}|[a-fA-F\d]{6}|[a-fA-F\d]{8})$/.test(string(r.color, path + '.color')),
        path + '.color',
      )
    }
    if (r.avatar !== undefined) {
      check(
        isSafeImage(r.avatar) && r.avatar.startsWith('data:'),
        path + '.avatar',
        tr('头像无效', 'Invalid avatar.'),
      )
    }
    const member: Member = { ...r, id: unique(r.id, path + '.id', memberIds), name, short }
    if (r.qr !== undefined) {
      member.qr = {}
      for (const [key, ref] of Object.entries(row(r.qr, path + '.qr'))) {
        check(
          key.trim() && isSafeImage(ref, 'qr'),
          path + '.qr',
          tr('收款码无效', 'Invalid payment QR image.'),
        )
        member.qr[key] = ref
      }
    }
    return member
  })
  function memberId(value: unknown, path: string) {
    const key = id(value, path)
    check(memberIds.has(key), path, tr('找不到对应成员', 'Unknown member.'))
    return key
  }
  const methods =
    source.methods === undefined
      ? [...defaultMethods]
      : list(source.methods, 'methods').map((v, i) => {
          const method = string(v, `methods[${i}]`)
          check(method.trim(), `methods[${i}]`, tr('支付方式不能为空', 'Payment method is required.'))
          return method
        })
  check(
    new Set(methods).size === methods.length,
    'methods',
    tr('支付方式重复', 'Duplicate payment method.'),
  )

  function entry(r: Row, path: string): Entry {
    timestamps(r, path)
    // A creator can have left the ledger and a historical method can have been removed.
    if (r.createdBy !== undefined && r.createdBy !== '') id(r.createdBy, path + '.createdBy')
    if (r.rateSource !== undefined) string(r.rateSource, path + '.rateSource')
    if (r.rate !== undefined) numeric(r.rate, path + '.rate')
    const currency = r.currency
    check(
      currency === 'JPY' || currency === 'CNY',
      path + '.currency',
      tr('币种无效', 'Invalid currency.'),
    )
    return {
      ...r,
      id: unique(r.id, path + '.id', entryIds),
      date: string(r.date, path + '.date'),
      amount: numeric(r.amount, path + '.amount'),
      currency,
      method: optionalText(r.method, path + '.method'),
      note: optionalText(r.note, path + '.note'),
    }
  }

  function splitOf(value: unknown, path: string): Split {
    const r = row(value, path)
    const mode = r.mode
    check(
      mode === 'equal' || mode === 'amount' || mode === 'ratio' || mode === 'items',
      path + '.mode',
      tr('分账方式无效', 'Invalid split method.'),
    )
    const participants = list(r.members, path + '.members').map((v) => memberId(v, path + '.members'))
    const ids = new Set(participants)
    const split: Split = { ...r, mode, members: participants }
    if (r.values !== undefined) {
      const values = row(r.values, path + '.values')
      split.values = {}
      for (const [key, value] of Object.entries(values)) {
        check(
          ids.has(key),
          path + '.values',
          tr('分配金额含有未参与的成员', 'Unexpected member in split values.'),
        )
        const amount = numeric(value, path + '.values')
        check(amount >= 0, path + '.values', tr('分摊数值不能为负', 'Split values must be nonnegative.'))
        split.values[key] = amount
      }
    }
    if (r.items !== undefined) {
      split.items = list(r.items, path + '.items').map((v, i) => {
        const itemPath = `${path}.items[${i}]`
        const it = row(v, itemPath)
        const people =
          it.members === undefined
            ? []
            : list(it.members, itemPath + '.members').map((id) => memberId(id, itemPath + '.members'))
        check(
          people.every((id) => ids.has(id)) && new Set(people).size === people.length,
          itemPath + '.members',
          tr('菜品分摊人无效', 'Invalid item participants.'),
        )
        const price = numeric(it.price, itemPath + '.price')
        check(price >= 0, itemPath + '.price')
        return { ...it, name: optionalText(it.name, itemPath + '.name'), price, members: people }
      })
    }
    return split
  }

  const bills = list(source.bills, 'bills').map((value, i): Bill => {
    const path = `bills[${i}]`
    const r = row(value, path)
    const kind = r.kind === undefined ? 'meal' : r.kind
    check(kind === 'meal' || kind === 'carry', path + '.kind', tr('账目类型无效', 'Invalid bill type.'))
    check(!('from' in r || 'to' in r), path)
    const bill: Bill = {
      ...entry(r, path),
      kind,
      meal: optionalText(r.meal, path + '.meal'),
      title: optionalText(r.title, path + '.title'),
      payer: memberId(r.payer, path + '.payer'),
      split: splitOf(r.split, path + '.split'),
    }
    if (r.payers !== undefined) {
      bill.payers = list(r.payers, path + '.payers').map((value, j) => {
        const who = `${path}.payers[${j}]`
        const p = row(value, who)
        return { ...p, id: memberId(p.id, who + '.id'), amount: numeric(p.amount, who + '.amount') }
      })
    }
    if (r.photos !== undefined) {
      const refs = list(r.photos, path + '.photos')
      check(
        refs.length <= 4 && refs.every((ref): ref is string => isSafeImage(ref, 'receipts')),
        path + '.photos',
        tr('小票图片无效或超过 4 张', 'Invalid receipt image or more than four photos.'),
      )
      bill.photos = [...refs]
    }
    const error = billError(bill, undefined, lang)
    if (error) throw new Error(path + ' · ' + error)
    return bill
  })

  const groups = new Map<string, Payment[]>()
  const payments =
    source.payments === undefined
      ? []
      : list(source.payments, 'payments').map((value, i): Payment => {
          const path = `payments[${i}]`
          const r = row(value, path)
          check(!('kind' in r || 'split' in r || 'payer' in r), path)
          const payment: Payment = {
            ...entry(r, path),
            from: memberId(r.from, path + '.from'),
            to: memberId(r.to, path + '.to'),
          }
          if (
            r.settlementGroup !== undefined ||
            r.allocations !== undefined ||
            r.settlementSize !== undefined ||
            r.settlementMode !== undefined ||
            r.settlementSimplified !== undefined
          ) {
            const group = id(r.settlementGroup, path + '.settlementGroup')
            check(Number.isSafeInteger(r.settlementSize), path + '.settlementSize')
            check(typeof r.settlementSimplified === 'boolean', path + '.settlementSimplified')
            check(
              r.settlementMode === 'JPY' || r.settlementMode === 'CNY' || r.settlementMode === 'split',
              path + '.settlementMode',
            )
            const seen = new Set<string>()
            payment.allocations = list(r.allocations, path + '.allocations').map((line, j) => {
              const key = `${path}.allocations[${j}]`
              const item = row(line, key)
              const from = memberId(item.from, key + '.from')
              const to = memberId(item.to, key + '.to')
              const { currency } = item
              check(currency === 'JPY' || currency === 'CNY', key + '.currency')
              const pair = [...[from, to].sort(), currency].join('|')
              check(
                from !== to && !seen.has(pair),
                key,
                tr('冲抵成员重复', 'Duplicate allocation pair.'),
              )
              seen.add(pair)
              const amount = numeric(item.amount, key + '.amount')
              const rate = numeric(item.rate, key + '.rate')
              check(
                amount > 0 && !isZero(amount, currency) && amount <= Number.MAX_SAFE_INTEGER / 100,
                key + '.amount',
              )
              check(isValidRate(rate), key + '.rate')
              return { ...item, from, to, amount, currency, rate }
            })
            const rows = groups.get(group) ?? []
            rows.push(payment)
            groups.set(group, rows)
          }
          const error = paymentError(payment, lang)
          if (error) throw new Error(path + ' · ' + error)
          return payment
        })
  for (const rows of groups.values()) {
    check(
      validSettlementGroup(rows),
      'payments',
      tr(
        '结算记录缺失或金额不匹配，请整组操作',
        'A settlement is incomplete or inconsistent. Keep all transfers in the group together.',
      ),
    )
  }

  return { ...source, version: 1, members, methods, bills, payments }
}
