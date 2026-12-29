import { afterEach, describe, expect, it } from 'vitest'
import {
  billError,
  debtsPairwise,
  debtsSimplified,
  isValidRate,
  minorUnits,
  netByMember,
  pairBalance,
  pairHistory,
  parseNum,
  paymentError,
  roundedSharesOf,
  roundCur,
  setRateTable,
  sharesOf,
} from '../src/calc'
import type { Bill, Currency, Ledger, Mode, Payment } from '../src/types'
import {
  planSettlement,
  settlementPayments,
  settlementTransfers,
  type SettlementTarget,
} from '../src/settlement'
import { parseLedger } from '../src/validation'

const date = '2026-11-21'
const modes: Mode[] = ['split', 'JPY', 'CNY']

function debt(from: string, to: string, amount: number, currency: Currency = 'JPY', rate = 0.04): Bill {
  return {
    id: 'bill',
    kind: 'meal',
    date,
    meal: '午餐',
    title: '聚餐',
    amount,
    currency,
    payer: to,
    split: { members: [from], mode: 'equal' },
    method: '',
    note: '',
    rate,
    rateSource: 'manual',
  }
}

function ledger(...bills: Bill[]): Ledger {
  const ids = new Set(bills.flatMap((b) => [b.payer, ...b.split.members]))
  return parseLedger({
    version: 1,
    members: [...ids].map((id) => ({ id, name: id, short: id })),
    methods: [],
    bills: bills.map((b, index) => ({ ...b, id: 'bill_' + index })),
    payments: [],
  })
}

function settle(data: Ledger, target: SettlementTarget) {
  const plan = planSettlement(data, target)
  const rows = settlementPayments(data, plan, { date, createdBy: 'a' })
  return parseLedger({ ...data, payments: [...data.payments, ...rows] })
}

function expectSettled(data: Ledger) {
  for (const mode of modes) {
    expect(debtsPairwise(data, mode)).toEqual([])
    expect(debtsSimplified(data, mode)).toEqual([])
    expect(netByMember(data, mode)).toEqual({})
  }
}

afterEach(() => setRateTable({}))

describe('minor units', () => {
  it('rounds signed halves symmetrically, even when decimal multiplication is inexact', () => {
    expect(roundCur(1.005, 'CNY')).toBe(1.01)
    expect(roundCur(-1.005, 'CNY')).toBe(-1.01)
    expect(roundCur(-0.5, 'JPY')).toBe(-1)
    expect(roundCur(-0.0049, 'CNY')).toBe(0)
    expect(parseNum('1元2')).toBeNaN()
  })

  it('preserves display totals and leaves the accounting shares fractional', () => {
    const bill = { ...debt('a', 'b', 1000), split: { mode: 'equal' as const, members: ['b', 'a', 'c'] } }
    expect(roundedSharesOf(bill)).toEqual({ b: 334, a: 333, c: 333 })
    expect(sharesOf(bill).a).toBe(1000 / 3)
    expect(roundedSharesOf({ ...bill, amount: 0.02, currency: 'CNY' })).toEqual({
      b: 0.01,
      a: 0.01,
      c: 0,
    })
  })

  it('rejects tiny exchange rates and allocations that can generate negative shares', () => {
    expect(isValidRate(1e-320)).toBe(false)
    expect(isValidRate(1e308)).toBe(false)
    const bill = debt('a', 'b', 100)
    expect(billError({ ...bill, rate: 1e-320 })).toContain('汇率')
    expect(billError({ ...bill, amount: 0.001 })).toContain('金额')
    expect(
      billError({ ...bill, split: { mode: 'amount', members: ['a', 'b'], values: { a: 100.4, b: 0 } } }),
    ).toContain('超过')
    expect(
      billError({
        ...bill,
        payers: [
          { id: 'a', amount: 49.9 },
          { id: 'b', amount: 50 },
        ],
      }),
    ).toContain('总额')
    const decimal = {
      ...bill,
      currency: 'CNY' as const,
      amount: 0.3,
      payers: [
        { id: 'a', amount: 0.1 },
        { id: 'b', amount: 0.2 },
      ],
    }
    expect(billError(decimal)).toBeNull()
  })
})

describe('explicit settlement', () => {
  it('discharges a half-yen balance with one payment, without creating a reverse debt', () => {
    const source = ledger({ ...debt('a', 'b', 1), split: { mode: 'equal', members: ['a', 'b'] } })
    const paid = settle(source, { kind: 'debt', from: 'a', to: 'b', currency: 'JPY', mode: 'split' })
    expect(paid.payments[0].amount).toBe(1)
    expect(paid.payments[0].allocations?.[0].amount).toBe(0.5)
    expectSettled(paid)
  })

  it('settles opposing currencies by explicit agreement in the chosen currency', () => {
    const source = ledger(debt('a', 'b', 1000), debt('b', 'a', 25, 'CNY', 0.05))
    const target = {
      kind: 'debt' as const,
      from: 'a',
      to: 'b',
      currency: 'CNY' as const,
      mode: 'CNY' as const,
    }
    const plan = planSettlement(source, target)
    expect(plan.transfers).toEqual([{ from: 'a', to: 'b', amt: 15, cur: 'CNY' }])
    expect(plan.allocations).toHaveLength(2)
    const paid = settle(source, target)
    expect(paid.payments).toHaveLength(1)
    expect(paid.payments[0]).toMatchObject({ from: 'a', to: 'b', amount: 15, currency: 'CNY' })
    expectSettled(paid)
    expectSettled(settle(source, { kind: 'pair', a: 'a', b: 'b', mode: 'JPY' }))
    expectSettled(settle(source, { kind: 'pair', a: 'a', b: 'b', mode: 'split' }))
  })

  it('keeps exact historical credits when the actual converted payment has to be rounded', () => {
    const source = ledger(debt('a', 'b', 1, 'CNY', 0.049))
    const paid = settle(source, { kind: 'pair', a: 'a', b: 'b', mode: 'JPY' })
    expect(paid.payments[0].amount).toBe(20)
    expect(paid.payments[0].allocations?.[0]).toMatchObject({ amount: 1, currency: 'CNY' })
    expectSettled(paid)
  })

  it('uses the currency of the selected single debt and records later edits as signed differences', () => {
    const source = ledger(debt('a', 'b', 1000), debt('a', 'b', 100, 'CNY'))
    const paid = settle(source, { kind: 'debt', from: 'a', to: 'b', currency: 'JPY', mode: 'split' })
    expect(pairBalance(paid, 'a', 'b', 'split')).toEqual({ CNY: 100 })
    paid.bills[0].amount = 400
    expect(pairBalance(parseLedger(paid), 'a', 'b', 'split')).toEqual({ JPY: -600, CNY: 100 })
  })

  it('locks the effective rate of the outstanding lots, even if publication dates change later', () => {
    setRateTable({ '2026-11-20': 0.04, [date]: 0.05 })
    const source = ledger(
      { ...debt('a', 'b', 1000), date: '2026-11-20', rateSource: 'auto' },
      { ...debt('a', 'b', 1000), rateSource: 'auto' },
    )
    const paid = settle(source, { kind: 'pair', a: 'a', b: 'b', mode: 'CNY' })
    expect(paid.payments[0].amount).toBe(90)
    expect(paid.payments[0].allocations?.[0].rate).toBeCloseTo(0.045, 8)
    setRateTable({ [date]: 0.03 })
    expectSettled(parseLedger(paid))
    expect(pairHistory(paid, 'a', 'b', 'CNY').find((f) => f.type === 'payment')?.vamt).toBeCloseTo(90)
  })

  it('rejects stale, reversed, empty and backdated plans before creating any payment', () => {
    const source = ledger(debt('a', 'b', 1000))
    const plan = planSettlement(source, { kind: 'all', mode: 'split' })
    expect(plan.minDate).toBe(date)
    expect(() => settlementPayments(source, plan, { date: '2026-11-20' })).toThrow(/日期/)
    const reversed = planSettlement(source, {
      kind: 'debt',
      from: 'b',
      to: 'a',
      mode: 'split',
      currency: 'JPY',
    })
    expect(() => settlementPayments(source, reversed, { date })).toThrow(/余额/)
    source.bills[0].amount++
    expect(() => settlementPayments(source, plan, { date, lang: 'en' })).toThrow(/Balances changed/)
    const empty = ledger()
    expect(() => settle(empty, { kind: 'all', mode: 'JPY' })).toThrow()
    expect(source.payments).toEqual([])
  })
})

describe('group settlement', () => {
  const target = { kind: 'all' as const, mode: 'split' as const, simplified: true }

  it('routes money from debtor to final creditor and clears the original chain without a cycle', () => {
    const source = ledger(debt('a', 'b', 1000), debt('b', 'c', 1000))
    const paid = settle(source, target)
    expect(paid.payments).toHaveLength(1)
    expect(paid.payments[0]).toMatchObject({ from: 'a', to: 'c', currency: 'JPY', amount: 1000 })
    expect(paid.payments[0].allocations).toHaveLength(2)
    expectSettled(paid)
  })

  it('provides an auditable, reversible record for a cycle requiring no money to change hands', () => {
    const source = ledger(debt('a', 'b', 1000), debt('b', 'c', 1000), debt('c', 'a', 1000))
    expect(planSettlement(source, target).transfers).toEqual([])
    const paid = settle(source, target)
    expect(paid.payments[0].amount).toBe(0)
    expect(paymentError(paid.payments[0])).toBeNull()
    expectSettled(paid)
    expect(paymentError({ ...paid.payments[0], settlementGroup: undefined })).toContain('金额')
    expect(parseLedger({ ...paid, payments: [] })).toEqual(source)
  })

  it('finds a better matching than the greedy plan for a small group', () => {
    const source = ledger(debt('a', 'x', 8), debt('b', 'x', 5), debt('b', 'y', 2), debt('c', 'y', 6))
    expect(debtsSimplified(source, 'JPY')).toHaveLength(4)
    const transfers = settlementTransfers(source, 'JPY', true)
    expect(transfers).toHaveLength(3)
    expect(transfers).toContainEqual({ from: 'a', to: 'y', cur: 'JPY', amt: 8 })
    expectSettled(settle(source, target))
  })

  it('rounds the entire incoming side and outgoing side to the same total', () => {
    const source = ledger(debt('a', 'x', 11.5), debt('b', 'x', 13.5), debt('c', 'x', 31))
    const transfers = settlementTransfers(source, 'JPY', true)
    expect(transfers.reduce((sum, t) => sum + t.amt, 0)).toBe(56)
    expectSettled(settle(source, target))
  })

  it('rejects incomplete, tampered or duplicated settlement group rows on import', () => {
    const source = ledger(debt('a', 'b', 12), debt('a', 'c', 15))
    const paid = settle(source, target)
    const [first, second] = paid.payments
    expect(first.allocations?.length).toBe(2)
    expect(second.allocations).toEqual([])
    const bad: Payment[][] = [
      [first],
      [second],
      [first, { ...second, amount: second.amount + 1 }],
      [first, { ...second, currency: 'CNY' }],
      [first, { ...second, date: '2026-11-20' }],
      [first, { ...second, allocations: first.allocations }],
      [first, { ...second, creditCurrency: 'CNY' }],
      [{ ...first, allocations: first.allocations!.map((a) => ({ ...a, from: 'missing' })) }, second],
      [{ ...first, allocations: first.allocations!.map((a) => ({ ...a, rate: 0 })) }, second],
      [{ ...first, allocations: [] }, second],
    ]
    for (const payments of bad) expect(() => parseLedger({ ...paid, payments })).toThrow()
    expect(parseLedger(JSON.parse(JSON.stringify(paid)))).toEqual(paid)
  })

  it('balances a deterministic sample of mixed-rate ledgers in all six settlement views', () => {
    let seed = 42
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed * n) / 2 ** 32)
    }
    for (let sample = 0; sample < 15; sample++) {
      const n = sample + 2
      const bills = Array.from({ length: 24 }, () => {
        const i = rand(n)
        const j = (i + 1 + rand(n - 1)) % n
        return debt(
          'm' + i,
          'm' + j,
          (100 + rand(100000)) / 100,
          rand(2) ? 'JPY' : 'CNY',
          (300 + rand(300)) / 10000,
        )
      })
      const source = ledger(...bills)
      for (const mode of modes) {
        for (const simplified of [false, true]) {
          const options = { kind: 'all' as const, mode, simplified }
          const plan = planSettlement(source, options)
          expect(plan.transfers).toEqual(settlementTransfers(source, mode, simplified))
          for (const t of plan.transfers) {
            expect(t.amt).toBeGreaterThan(0)
            expect(Number.isSafeInteger(minorUnits(t.amt, t.cur))).toBe(true)
          }
          expectSettled(settle(source, options))
        }
      }
    }
  })
})
