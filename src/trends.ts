import { convert, monthly, rateOf, type DateRange } from './calc'
import { inRange, monthLabel, monthOffset, monthRange, prettyDate, today } from './ledger'
import type { Currency, Language, Ledger } from './types'

export type Period = { key: string; label: string; title: string; amount: number; filter: DateRange }
type Interval = 'day' | 'week' | 'month' | 'year'
const day = 86400000
const indexOf = (key: string) => Date.parse(key + 'T00:00:00Z') / day
const dayAt = (n: number) => new Date(n * day).toISOString().slice(0, 10)
const ym = (date: string) => +date.slice(0, 4) * 12 + +date.slice(5, 7) - 1
export function monthlyTrend(d: Ledger, cur: Currency, lang: Language, end: string, length: number) {
  const totals = monthly(d, cur)
  return Array.from({ length }, (_, i): Period => {
    const key = monthOffset(end, i - length + 1)
    return {
      key,
      label: monthLabel(key, lang, false),
      title: monthLabel(key, lang),
      amount: totals[key] || 0,
      filter: monthRange(key),
    }
  })
}

// An explicit date range is shared by the chart, the other summaries and any
// drill-down. Complete calendar months can include partial edges at both ends.
export function rangeTrend(d: Ledger, cur: Currency, lang: Language, range: DateRange) {
  const bills = d.bills.filter((b) => b.kind !== 'carry' && inRange(b.date, range))
  if (!bills.length) return { unit: 'month' as Interval, points: [] as Period[] }
  const dates = bills.map((b) => b.date).sort()
  const first = range.from || dates[0]
  const last = range.to || dates.at(-1)!
  const end = last > today() && dates.at(-1)! <= today() ? today() : last
  const from = indexOf(first),
    to = indexOf(end)
  const count = to - from + 1
  const months = ym(end) - ym(first) + 1
  const unit: Interval = count <= 31 ? 'day' : count <= 100 ? 'week' : months <= 24 ? 'month' : 'year'
  const step = unit === 'year' ? Math.ceil((+end.slice(0, 4) - Number(first.slice(0, 4)) + 1) / 24) : 1
  const points: Period[] = []
  const stamp = (date: string) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10))
  for (let n = from; n <= to;) {
    const key = dayAt(n)
    let until = n
    if (unit === 'week') until = Math.min(n + 6, to)
    if (unit === 'month') until = Math.min(to, indexOf(monthRange(key.slice(0, 7)).to!))
    if (unit === 'year')
      until = Math.min(
        to,
        indexOf(String(Math.min(9999, +key.slice(0, 4) + step - 1)).padStart(4, '0') + '-12-31'),
      )
    const upper = dayAt(until)
    const filter = { from: key, to: upper }
    const label =
      unit === 'day' || unit === 'week'
        ? stamp(key)
        : unit === 'year'
          ? key.slice(0, 4)
          : months > 12
            ? key.slice(2, 7).replace('-', '/')
            : monthLabel(key.slice(0, 7), lang, false)
    const title =
      key === upper
        ? prettyDate(key, lang, true)
        : monthRange(key.slice(0, 7)).to === upper && key.endsWith('-01')
          ? monthLabel(key.slice(0, 7), lang)
          : key + ' – ' + upper
    points.push({ key, filter, title, label, amount: 0 })
    n = until + 1
  }
  for (const bill of bills) {
    const bucket = points.find((point) => inRange(bill.date, point.filter))
    if (bucket) bucket.amount += convert(bill.amount, bill.currency, cur, rateOf(bill, d))
  }
  return { unit, points }
}
