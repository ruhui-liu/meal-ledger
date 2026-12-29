import { creditOf, payersOf, rateOf, sharesOf } from './calc'
import { allEntries, isBill, nameOf, splitTypes, titleOf, translate } from './ledger'
import type { Language, Ledger } from './types'
import { parseLedger } from './validation'

export function parseBackup(contents: string, lang: Language) {
  let json: unknown
  try {
    json = JSON.parse(contents.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(
      lang === 'en'
        ? 'Cannot read this JSON file. Choose a ledger backup.'
        : '无法解析 JSON 文件，请选择账本备份。',
    )
  }
  return parseLedger(json, lang)
}
export function ledgerSummary(d: Ledger, lang: Language) {
  const receipts = d.bills.flatMap((b) => b.photos || [])
  const codes = d.members.flatMap((m) => Object.values(m.qr || {}))
  const external = [...receipts, ...codes].some((s) => !s.startsWith('data:'))
  const count = d.bills.filter((b) => b.kind !== 'carry').length
  const carried = d.bills.length - count
  const text =
    lang === 'en'
      ? [
          d.members.length + ' people',
          count + ' expenses',
          carried + ' opening balances',
          d.payments.length + ' payments',
          receipts.length + ' photos',
          codes.length + ' payment codes',
        ]
      : [
          d.members.length + ' 名成员',
          count + ' 笔消费',
          carried + ' 笔期初结转',
          d.payments.length + ' 笔还款',
          receipts.length + ' 张照片',
          codes.length + ' 张收款码',
        ]
  return { external, text: text.join(' · ') }
}

// Double-quoting alone does not prevent Excel from evaluating a user-entered formula.
function csvCell(value: unknown) {
  let text = String(value ?? '')
  if (typeof value === 'string' && /^(?:[\r\n\t]|[\s\u0000-\u001f]*[=+@\-＝＋＠－])/.test(text))
    text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}
export function toCsv(d: Ledger, lang: Language) {
  const tr = (zh: string, en: string) => (lang === 'zh' ? zh : en)
  const t = (s: string) => translate(s, lang)
  const member = (id: string) => nameOf(d, id)
  const rows: unknown[][] = [
    [
      tr('类型', 'Type'),
      tr('日期', 'Date'),
      tr('餐别', 'Meal'),
      tr('地点或内容', 'Title'),
      tr('币种', 'Currency'),
      tr('金额', 'Amount'),
      tr('付款人', 'Paid by'),
      tr('支付方式', 'Payment method'),
      tr('分账方式', 'Split'),
      ...d.members.map((m) => m.name + ' (' + m.short + ')'),
      tr('汇率 (1 JPY = CNY)', 'CNY per JPY'),
      tr('备注', 'Notes'),
      tr('结算组', 'Settlement group'),
      tr('实际抵扣', 'Debts cleared'),
      tr('记录人', 'Recorded by'),
      tr('账目编号', 'Entry ID'),
    ],
  ]
  for (const r of allEntries(d).reverse()) {
    const bill = isBill(r)
    const rate = rateOf(r, d)
    const shares = bill ? sharesOf(r) : {}
    const paid = bill
      ? payersOf(r)
          .map((p) => member(p.id) + ((r.payers?.length || 0) > 1 ? ' ' + p.amt : ''))
          .join(' / ')
      : member(r.from)
    let cleared = ''
    if (!bill) {
      const credit = creditOf(r, rate)
      cleared =
        r.allocations
          ?.map((a) => member(a.from) + ' → ' + member(a.to) + ' ' + a.amount + ' ' + a.currency)
          .join(' / ') ||
        (r.settlementGroup ? tr('见同组抵扣', 'See group') : credit.amt + ' ' + credit.cur)
    }
    rows.push([
      t(!bill ? '还款' : r.kind === 'carry' ? '期初结转' : '消费'),
      r.date,
      bill ? t(r.meal) : '',
      bill ? r.title : titleOf(r, d, lang),
      r.currency,
      r.amount,
      paid,
      t(r.method),
      bill ? t(splitTypes[r.split.mode]) : '',
      ...d.members.map((m) => shares[m.id] ?? ''),
      rate,
      r.note,
      bill ? '' : r.settlementGroup,
      cleared,
      r.createdBy ? member(r.createdBy) : '',
      r.id,
    ])
  }
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}

export function download(name: string, content: string, type: 'json' | 'csv' = 'json') {
  const blob = new Blob([content], {
    type: type === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = name.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_') + '.' + type
  link.href = url
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
