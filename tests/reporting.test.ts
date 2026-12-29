import { expect, it, describe } from 'vitest'
import data from '../data/ledger.json'
import { parseLedger } from '../src/validation'
import { ledgerSummary, parseBackup, toCsv } from '../src/backup'
import { monthlyTrend, rangeTrend } from '../src/trends'
import { stats } from '../src/calc'
import { inRange, monthOffset, monthRange } from '../src/ledger'
import type { DateRange } from '../src/calc'

const book = parseLedger(data)
describe('portable exports', () => {
  it('round-trips a BOM-prefixed v1 file without changing the input', () => {
    const raw = JSON.stringify(data)
    const parsed = parseBackup('\ufeff' + raw, 'zh')
    expect(parsed).toEqual(book)
    expect(JSON.stringify(data)).toBe(raw)
    expect(ledgerSummary(parsed, 'zh').external).toBe(true)
    expect(() => parseBackup('{not-json}', 'en')).toThrow(/JSON/)
    expect(() => parseBackup('{"members":{},"bills":[]}', 'zh')).toThrow(/members/)
  })
  it('quotes embedded newlines, double quotes, and spreadsheet formulas in all user fields', () => {
    const d = structuredClone(book)
    d.bills[0].title = '=WEBSERVICE("untrusted")'
    d.bills[0].note = '\t@formula with "quotes",\ncontinuation'
    d.members[0].name = ' +2'
    const csv = toCsv(d, 'en')
    expect(csv).toContain('"\'=WEBSERVICE(""untrusted"")"')
    expect(csv).toContain('"\'\t@formula with ""quotes"",\ncontinuation"')
    expect(csv).toContain('"\' +2 (')
    expect(csv).not.toContain('data:image/')
    expect(csv).toContain('Debts cleared')
    expect(csv).toContain(book.payments[0].id)
  })
})
describe('calendar aggregation', () => {
  it('uses valid local calendar bounds', () => {
    expect(monthRange('2024-02').to).toBe('2024-02-29')
    expect(monthRange('2100-02').to).toBe('2100-02-28')
    expect(monthOffset('2026-12', 1)).toBe('2027-01')
    expect(monthOffset('2026-01', -1)).toBe('2025-12')
    expect(monthOffset('9999-12', 1)).toBe('9999-12')
  })
  it('applies the same day filters to the report, chart, and every drill-down', () => {
    const dates = book.bills
      .filter((b) => b.kind === 'meal')
      .map((b) => b.date)
      .sort()
    const last = dates.at(-1)!
    const ranges: DateRange[] = [
      { from: last, to: last },
      { from: dates[0] },
      { to: last },
      monthRange(last.slice(0, 7)),
      { from: '2026-11-07', to: '2026-12-14' },
      { from: '2000-03-01', to: last },
      { from: '1900-01-01', to: '9999-12-31' },
    ]
    for (const range of ranges) {
      for (const cur of ['CNY', 'JPY'] as const) {
        const { points } = rangeTrend(book, cur, 'zh', range)
        expect(points.length).toBeLessThanOrEqual(31)
        const sum = points.reduce((n, p) => n + p.amount, 0)
        const field = cur === 'CNY' ? 'toCNY' : 'toJPY'
        expect(sum).toBeCloseTo(stats(book, range).total.amt[field], 7)
        for (const pt of points) {
          expect(pt.amount).toBeCloseTo(stats(book, pt.filter).total.amt[field], 7)
          expect(inRange(pt.filter.from!, range)).toBe(true)
          expect(inRange(pt.filter.to!, range)).toBe(true)
        }
      }
    }
  })
  it('preserves zero-spend months and excludes opening balances', () => {
    const result = monthlyTrend(book, 'JPY', 'zh', '2026-06', 6)
    expect(result).toHaveLength(6)
    expect(result[0].key).toBe('2026-01')
    for (const p of result) expect(p.amount).toBeCloseTo(stats(book, p.filter).total.amt.toJPY)
  })
})
