import { describe, expect, it } from 'vitest'
import {
  apportion,
  billError,
  debtsPairwise,
  flows,
  minorUnits,
  netByMember,
  sharesOf,
  stats,
} from '../src/calc'
import { splitContributions } from '../src/rounding'
import type { Bill, Currency, Split } from '../src/types'
import { parseLedger } from '../src/validation'

const members = ['x', 'y', 'z']
const split: Split = { mode: 'equal', rounding: 'minor', members }
const basic: Bill = {
  id: 'bill',
  kind: 'meal',
  meal: '午餐',
  date: '2026-10-10',
  title: '店',
  amount: 3,
  currency: 'JPY',
  payer: 'a',
  split,
  method: '',
  note: '',
}
const data = (bill: Bill) =>
  parseLedger({
    version: 1,
    members: ['a', 'b', ...members].map((id) => ({ id, name: id, short: id })),
    bills: [bill],
    payments: [],
    methods: [],
  })

describe('whole-unit allocations on new bills', () => {
  it('keeps historical balances unchanged and assigns a single yen on a new bill', () => {
    const legacy = { ...basic, amount: 1, split: { ...split, rounding: undefined } }
    const updated = { ...basic, amount: 1 }
    expect(sharesOf(legacy).x).toBe(1 / 3)
    expect(sharesOf(updated)).toEqual({ x: 1, y: 0, z: 0 })
    expect(debtsPairwise(data(updated), 'split')).toEqual([{ from: 'x', to: 'a', cur: 'JPY', amt: 1 }])
    expect(stats(data(updated)).per.x.used.JPY).toBe(1)
  })

  it('applies consistent largest-remainder rules across all split modes and both currencies', () => {
    const values = { x: 1, y: 0, z: 0 }
    expect(sharesOf({ ...basic, split: { ...split, mode: 'amount', values } })).toEqual({
      x: 2,
      y: 1,
      z: 0,
    })
    const ratio = { ...split, mode: 'ratio' as const, values: { x: 0.5, y: 1.5, z: 0 } }
    expect(sharesOf({ ...basic, currency: 'CNY', amount: 0.03, split: ratio })).toEqual({
      x: 0.01,
      y: 0.02,
      z: 0,
    })
    const items = [
      { name: 'a', price: 10, members: ['x', 'y'] },
      { name: 'b', price: 15, members: ['z'] },
    ]
    expect(sharesOf({ ...basic, amount: 11, split: { ...split, mode: 'items', items } })).toEqual({
      x: 2,
      y: 2,
      z: 7,
    })
    expect(apportion(Array(3).fill(1000 / 3), 1000, 'JPY')).toEqual([334, 333, 333])
    expect(apportion([0, 0, 0], 2, 'JPY')).toEqual([0, 0, 0])
  })

  it('preserves every payer and participant total even when their ideal pairwise debt is sub-unit', () => {
    const source = data({
      ...basic,
      payers: [
        { id: 'a', amount: 1 },
        { id: 'b', amount: 2 },
      ],
    })
    expect(flows(source)).toHaveLength(3)
    expect(flows(source).every((f) => f.amt === 1)).toBe(true)
    expect(netByMember(source, 'split')).toEqual({
      x: { JPY: -1 },
      y: { JPY: -1 },
      z: { JPY: -1 },
      a: { JPY: 1 },
      b: { JPY: 2 },
    })
  })

  it('nets overlapping payers and participants while preserving every cent', () => {
    const source = data({
      ...basic,
      currency: 'CNY',
      amount: 0.05,
      payer: 'x',
      payers: [
        { id: 'x', amount: 0.02 },
        { id: 'b', amount: 0.03 },
      ],
    })
    const balance = netByMember(source, 'split')
    const asCents = (id: string) => minorUnits(balance[id]?.CNY ?? 0, 'CNY')
    expect(['x', 'y', 'z', 'b'].map(asCents)).toEqual([0, -2, -1, 3])
    expect(flows(source).every((f) => f.from !== f.to)).toBe(true)
  })

  it('rejects fractional minor-unit amounts and unsupported rounding modes on import', () => {
    const malformed: Bill[] = [
      { ...basic, amount: 1.5 },
      { ...basic, currency: 'CNY', amount: 1.005 },
      {
        ...basic,
        payers: [
          { id: 'a', amount: 1.5 },
          { id: 'b', amount: 1.5 },
        ],
      },
      { ...basic, split: { ...split, mode: 'amount', values: { x: 0.2, y: 0.8, z: 0 } } },
      { ...basic, split: { ...split, mode: 'items', items: [{ name: '小菜', price: 1.2, members }] } },
    ]
    for (const bill of malformed) {
      expect(billError(bill, undefined, 'en')).toMatch(/yen|decimal/)
      expect(() => data(bill)).toThrow()
    }
    const source = data(basic)
    expect(() =>
      parseLedger({ ...source, bills: [{ ...basic, split: { ...split, rounding: 'guess' } }] }),
    ).toThrow()
  })
})

describe('proportional multi-payer matrix', () => {
  function check(shares: number[], payments: number[], cur: Currency) {
    const factor = cur === 'CNY' ? 100 : 1
    const total = shares.reduce((a, b) => a + b, 0)
    const portions = splitContributions(
      shares.map((n) => n / factor),
      payments.map((n) => n / factor),
      cur,
    ).map((row) => row.map((value) => minorUnits(value, cur)))
    expect(portions.map((row) => row.reduce((sum, n) => sum + n, 0))).toEqual(shares)
    expect(payments.map((_, j) => portions.reduce((sum, row) => sum + row[j], 0))).toEqual(payments)
    for (const [i, row] of portions.entries()) {
      for (const [j, value] of row.entries()) {
        // Cross-multiply with exact integers rather than rounding the ideal quotient again.
        const error = BigInt(value) * BigInt(total) - BigInt(shares[i]) * BigInt(payments[j])
        expect(error > -BigInt(total) && error < BigInt(total)).toBe(true)
      }
    }
  }

  it('conserves both sides for 512 irregular groups including uneven multi-payer bills', () => {
    let seed = 27391
    const draw = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * limit)
    }
    const partition = (sum: number) => {
      const cuts = Array.from({ length: draw(11) }, () => draw(sum + 1)).sort((a, b) => a - b)
      cuts.push(sum)
      return cuts.map((v, i) => v - (cuts[i - 1] ?? 0))
    }
    for (let index = 0; index < 256; index++) {
      const total = 1 + draw([7, 500, 100000, 2000000000][index % 4])
      const payers = partition(total)
      const diners = partition(total)
      check(diners, payers, 'JPY')
      check(diners, payers, 'CNY')
    }
  }, 15000)

  it('covers exact cells, zero shares, indivisible cents and products beyond 2^53', () => {
    check([1, 1, 2, 2], [1, 2, 3], 'JPY')
    check([4, 4, 0, 8], [0, 2, 6, 8], 'CNY')
    check([10, 199, 311], [100, 200, 100, 120], 'JPY')
    check([1_000_000_000, 1, 999_999_999], [900_000_000, 1_100_000_000], 'CNY')
    expect(() => splitContributions([1, 1], [3], 'JPY')).toThrow()
  })
})
