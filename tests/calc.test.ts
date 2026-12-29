import { afterEach, describe, expect, it } from 'vitest'
import {
  billError,
  convert,
  creditOf,
  debtsPairwise,
  debtsSimplified,
  flows,
  isZero,
  latestRateDate,
  monthly,
  netByMember,
  pairBalance,
  pairHistory,
  parseNum,
  payersOf,
  paymentError,
  rateInfo,
  rateOf,
  roundCur,
  setRateTable,
  sharesOf,
  stats,
} from '../src/calc'
import type { Bill, Payment } from '../src/types'

const d1 = '2026-10-01'
const d2 = '2026-10-02'
const d3 = '2026-10-03'
const bill = (patch: Partial<Bill> = {}): Bill => ({
  id: 'b1',
  kind: 'meal',
  meal: '晚餐',
  date: d1,
  title: 'A店',
  method: '现金',
  note: '',
  amount: 1200,
  currency: 'JPY',
  payer: 'a',
  split: { mode: 'equal', members: ['a', 'b', 'c'] },
  ...patch,
})
const advance = (patch: Partial<Bill> = {}) =>
  bill({
    amount: 1000,
    split: { mode: 'equal', members: ['b'] },
    ...patch,
  })
const payment = (patch: Partial<Payment> = {}): Payment => ({
  id: 'p1',
  date: d3,
  from: 'b',
  to: 'a',
  currency: 'CNY',
  amount: 65,
  method: '支付宝',
  note: '',
  ...patch,
})
const multiple = bill({
  payers: [
    { id: 'a', amount: 720 },
    { id: 'b', amount: 480 },
  ],
})
const data = (bills: Bill[] = [], payments: Payment[] = []) => ({ bills, payments })

afterEach(() => setRateTable({}))

describe('amounts and exchange rates', () => {
  it('accepts localized amounts, nested arithmetic and unary signs with normal precedence', () => {
    expect(parseNum('￥１，２００＋（４５０－５０）×２')).toBe(2000)
    expect(parseNum('23580円 ÷ 3 + .50 元')).toBe(7860.5)
    expect(parseNum('−2x(-.5) + 3X4／２')).toBe(7)
    expect(parseNum(12.5)).toBe(12.5)
  })

  it('rejects malformed or unsafe expressions and nonfinite intermediate results', () => {
    for (const value of [
      undefined,
      '',
      '1+',
      '1,2',
      '1.02.03',
      '1/0',
      '1/(1/0)',
      '0/0',
      '(1+2',
      '1+2)',
      '1**2',
      '()',
      '(1)2',
      'Infinity',
      Infinity,
      NaN,
      'Math.random()',
      '1; alert(1)',
      '+'.repeat(3000) + '1',
    ])
      expect(parseNum(value)).toBeNaN()
  })

  it('uses the original currency-specific settlement thresholds', () => {
    expect(roundCur(12.51, 'JPY')).toBe(13)
    expect(roundCur(12.346, 'CNY')).toBe(12.35)
    expect(isZero(-0.49, 'JPY')).toBe(true)
    expect(isZero(0.5, 'JPY')).toBe(false)
    expect(isZero(-0.0049, 'CNY')).toBe(true)
    expect(isZero(0.005, 'CNY')).toBe(false)
  })

  it('uses the most recent valid daily rate, then replaces it when a new rate appears', () => {
    setRateTable({ [d3]: 0.05, [d1]: 0.04, [d2]: 0, '2026-02-30': 1, '2026-12-12': NaN })
    expect(rateInfo(d1)).toEqual({ date: d1, rate: 0.04, exact: true })
    expect(rateInfo('2025-01-01')).toEqual({ date: d1, rate: 0.04, exact: false })
    expect(rateInfo(d2)).toEqual({ date: d1, rate: 0.04, exact: false })
    expect(latestRateDate()).toBe(d3)
    const original = advance({ rate: 0.03, date: d2, rateSource: 'ECB' })
    expect(rateOf(original, data())).toBe(0.04)
    setRateTable({ [d2]: 0.045 })
    expect(rateOf(original, data())).toBe(0.045)
    expect(rateOf({ ...original, rateSource: 'manual' }, data())).toBe(0.03)
    expect(convert(45, 'CNY', 'JPY', 0.045)).toBe(1000)
    expect(convert(1000, 'JPY', 'CNY', 0.045)).toBe(45)
  })

  it('falls back to stored rates and only then an estimate when no table is available', () => {
    expect(rateInfo(d1)).toBeNull()
    expect(latestRateDate()).toBe('')
    const ledger = data([bill({ rate: 0.06 })], [payment({ rate: 0.05 })])
    expect(rateOf({ date: d2 }, ledger)).toBe(0.06)
    expect(rateOf({ date: d3 }, ledger)).toBe(0.05)
    expect(rateOf({ date: d3, rate: 0.055 }, ledger)).toBe(0.055)
    expect(rateOf({ date: d1 }, data())).toBe(0.047)
  })
})

describe('splits', () => {
  const members = ['a', 'b', 'c']

  it('keeps fractional equal shares and distributes unassigned amounts to everyone', () => {
    expect(sharesOf(bill({ amount: 1000 })).c).toBe(1000 / 3)
    const split = { members, mode: 'amount' as const, values: { a: 0, b: 300, c: 150 } }
    expect(sharesOf(bill({ split }))).toEqual({ a: 250, b: 550, c: 400 })
  })

  it('uses arbitrary relative weights, including zero, independently of the bill currency', () => {
    const split = { members, mode: 'ratio' as const, values: { a: 800, b: 0, c: 1600 } }
    expect(sharesOf(bill({ split, amount: 90, currency: 'CNY' }))).toEqual({ a: 30, b: 0, c: 60 })
  })

  it('shares dishes before prorating service charges or discounts', () => {
    const split = {
      members,
      mode: 'items' as const,
      items: [
        { name: '咖喱', price: 600, members: ['a', 'b'] },
        { name: '汤', price: 300, members: ['b'] },
        { name: '共用', price: 300, members: [] },
      ],
    }
    expect(sharesOf(bill({ split, amount: 1320 }))).toEqual({ a: 440, b: 770, c: 110 })
    expect(sharesOf(bill({ split, amount: 1080 }))).toEqual({ a: 360, b: 630, c: 90 })
  })

  it('allocates to multiple payers in their actual proportions, excluding self-payments', () => {
    const ledger = data([multiple])
    expect(payersOf(multiple)).toEqual([
      { id: 'a', amt: 720 },
      { id: 'b', amt: 480 },
    ])
    expect(flows(ledger).map((f) => [f.from, f.to, f.amt])).toEqual([
      ['a', 'b', 160],
      ['b', 'a', 240],
      ['c', 'a', 240],
      ['c', 'b', 160],
    ])
    expect(pairBalance(ledger, 'b', 'a', 'split')).toEqual({ JPY: 80 })
    expect(netByMember(ledger, 'split')).toEqual({ a: { JPY: 320 }, b: { JPY: 80 }, c: { JPY: -400 } })
    expect(debtsSimplified(ledger, 'split')).toEqual([
      { from: 'c', to: 'a', cur: 'JPY', amt: 320 },
      { from: 'c', to: 'b', cur: 'JPY', amt: 80 },
    ])
  })
})

describe('chronological balances', () => {
  it('offsets oldest debts at their original rate, including payments made in another currency', () => {
    setRateTable({ [d1]: 0.04, [d2]: 0.05, [d3]: 0.03 })
    const ledger = data([advance({ date: d2, id: 'b2' }), advance()], [payment()])
    // 65 CNY clears the first 1,000 JPY (40 CNY), then 500 JPY of the next 1,000.
    expect(debtsPairwise(ledger, 'split')).toEqual([{ from: 'b', to: 'a', cur: 'JPY', amt: 500 }])
    expect(pairBalance(ledger, 'a', 'b', 'CNY')).toEqual({ CNY: -25 })
    expect(pairBalance(ledger, 'b', 'a', 'JPY')).toEqual({ JPY: 500 })
    expect(pairHistory(ledger, 'b', 'a', 'CNY').map((f) => [f.ref.id, f.sign, f.vamt])).toEqual([
      ['p1', -1, 65],
      ['b2', 1, 50],
      ['b1', 1, 40],
    ])
    ledger.payments.push(payment({ id: 'p2', amount: 25 }))
    expect(debtsPairwise(ledger, 'split')).toEqual([])
    expect(debtsPairwise(ledger, 'CNY')).toEqual([])
  })

  it('lets repayments target a preferred denomination first and carries any overpayment forward', () => {
    setRateTable({ [d1]: 0.04, [d3]: 0.05 })
    const bills = [advance(), advance({ id: 'b2', currency: 'CNY', amount: 100 })]
    const direct = payment({ amount: 30 })
    const cross = payment({ amount: 30, creditCurrency: 'JPY' })
    expect(pairBalance(data(bills, [direct]), 'b', 'a', 'split')).toEqual({ JPY: 1000, CNY: 70 })
    expect(pairBalance(data(bills, [cross]), 'b', 'a', 'split')).toEqual({ JPY: 250, CNY: 100 })
    const surplus = data(bills, [{ ...cross, amount: 150 }])
    expect(pairBalance(surplus, 'a', 'b', 'split')).toEqual({ JPY: 200 })
    expect(creditOf(cross, 0.05)).toEqual({ cur: 'JPY', amt: 600 })
    expect(creditOf({ ...cross, creditAmount: 605 }, 0.05)).toEqual({ cur: 'JPY', amt: 605 })
  })

  it('keeps opposing currencies distinct and only nets their converted residuals', () => {
    setRateTable({ [d1]: 0.04, [d2]: 0.05 })
    const counter = advance({
      id: 'b2',
      date: d2,
      currency: 'CNY',
      amount: 25,
      payer: 'b',
      split: { mode: 'equal', members: ['a'] },
    })
    const ledger = data([advance(), counter])
    expect(pairBalance(ledger, 'b', 'a', 'split')).toEqual({ JPY: 1000, CNY: -25 })
    expect(pairBalance(ledger, 'b', 'a', 'CNY')).toEqual({ CNY: 15 })
    expect(pairBalance(ledger, 'b', 'a', 'JPY')).toEqual({ JPY: 500 })
    expect(pairBalance(ledger, 'b', 'c', 'split')).toEqual({})
  })

  it('processes same-day bills first and suppresses settled original-currency fractions before conversion', () => {
    setRateTable({ [d1]: 0.04 })
    const ledger = data(
      [advance({ amount: 1000.4 })],
      [payment({ date: d1, currency: 'JPY', amount: 1000 })],
    )
    expect(debtsPairwise(ledger, 'CNY')).toEqual([])
    expect(debtsPairwise(ledger, 'split')).toEqual([])
    expect(debtsSimplified(ledger, 'JPY')).toEqual([])
    const sameDay = data([advance()], [payment({ amount: 40, date: d1 })])
    expect(debtsPairwise(sameDay, 'split')).toEqual([])
  })

  it('uses the rates of remaining same-currency lots after opposing bills cancel', () => {
    setRateTable({ [d1]: 0.04, [d2]: 0.05, [d3]: 0.03 })
    const reverse = bill({
      id: 'b3',
      date: d3,
      payer: 'b',
      split: { mode: 'equal', members: ['a'] },
    })
    const ledger = data([reverse, advance(), advance({ id: 'b2', date: d2 })])
    expect(pairBalance(ledger, 'b', 'a', 'CNY')).toEqual({ CNY: 40 })
  })
})

describe('spending reports', () => {
  it('excludes repayments and opening balances, handles both payers, and includes both date boundaries', () => {
    setRateTable({ [d1]: 0.04, [d2]: 0.05 })
    const ledger = data(
      [
        multiple,
        advance({ kind: 'carry', id: 'balance' }),
        advance({ date: d2, currency: 'CNY', amount: 25, method: '', title: ' A店 ', id: 'second' }),
        advance({ date: '2026-11-01', id: 'later' }),
      ],
      [payment()],
    )
    const report = stats(ledger, { from: d1, to: d2 })
    expect(report.total).toEqual({ count: 2, amt: { JPY: 1200, CNY: 25, toCNY: 73, toJPY: 1700 } })
    expect(report.per.a.paidCount).toBe(2)
    expect(report.per.b.paid.JPY).toBe(480)
    expect(report.per.b.used.toJPY).toBe(900)
    expect(report.per.b.joinCount).toBe(2)
    expect(report.places['A店']).toEqual(report.total)
    expect(report.methods['未记录'].amt.CNY).toBe(25)
    expect(monthly(ledger, 'CNY')).toEqual({ '2026-10': 73, '2026-11': 50 })
  })

  it('allows historical store and method names matching built-in properties', () => {
    const report = stats(data([bill({ title: '__proto__', method: 'constructor' })]))
    expect(report.places['__proto__'].count).toBe(1)
    expect(report.methods['constructor'].count).toBe(1)
    expect(Object.prototype).not.toHaveProperty('count')
  })
})

describe('entry validation', () => {
  it('rejects invalid dates, amounts and rates, with localized form feedback', () => {
    expect(billError(bill({ date: '2024-02-29' }))).toBeNull()
    expect(billError(bill({ date: '2025-02-29' }))).toContain('日期')
    expect(billError(bill({ amount: Infinity }), undefined, 'en')).toContain('amount')
    expect(billError(bill({ rateSource: 'manual', rate: 0 }))).toContain('汇率')
    expect(paymentError(payment({ to: 'b' }), 'en')).toContain('recipient')
    expect(paymentError(payment({ amount: 0 }))).toContain('金额')
    expect(paymentError(payment({ creditAmount: -1 }))).toContain('抵扣金额')
    expect(paymentError(payment())).toBeNull()
  })

  it('prevents ambiguous payers, invalid splits and over-allocation', () => {
    const members = ['a', 'b']
    expect(billError(multiple)).toBeNull()
    expect(billError({ ...multiple, amount: 2400 })).toContain('总额')
    expect(billError({ ...multiple, payer: 'c' })).toContain('付款人')
    expect(billError(bill({ split: { members: ['a', 'a'], mode: 'equal' } }))).toContain('重复')
    expect(billError(bill({ split: { members, mode: 'ratio', values: { a: 0, b: 0 } } }))).toContain(
      '比例',
    )
    expect(
      billError(bill({ split: { members, mode: 'amount', values: { a: 1000, b: 300 } } })),
    ).toContain('超过')
    const invalid = bill({ split: { members, mode: 'amount', values: { a: 0, b: -1 } } })
    expect(billError(invalid, (id) => (id === 'b' ? '李明' : id))).toContain('李明')
    expect(billError(bill({ split: { members, mode: 'items', items: [] } }))).toContain('菜')
  })
})
