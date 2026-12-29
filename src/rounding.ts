import type { Currency } from './types'

const factor: Record<Currency, number> = { JPY: 1, CNY: 100 }

function scaledAmount(n: number, cur: Currency) {
  const scaled = Math.abs(n) * factor[cur]
  // Compensate for binary representation at a half-unit, e.g. 1.005 × 100.
  return scaled + Math.min(1e-7, Number.EPSILON * scaled * 4)
}

/** Legal minor units, with symmetric half-up rounding for positive and negative values. */
export function minorUnits(n: number, cur: Currency) {
  const count = Math.round(scaledAmount(n, cur))
  return count === 0 ? 0 : Math.sign(n) * count
}

export function roundCur(n: number, cur: Currency) {
  return minorUnits(n, cur) / factor[cur]
}

export function isZero(n: number, cur: Currency) {
  return minorUnits(n, cur) === 0
}

/** Largest remainders receive the spare units, with ties resolved in source order. */
export function apportion(amounts: number[], total: number, cur: Currency): number[] {
  const values = amounts.map((amount) => scaledAmount(amount, cur))
  const result = values.map(Math.floor)
  const missing = minorUnits(total, cur) - result.reduce((sum, value) => sum + value, 0)
  // Incomplete form drafts can have no usable weights yet.
  if (
    !Number.isFinite(missing) ||
    missing < 0 ||
    missing > result.length ||
    amounts.some((n) => n < 0) ||
    !amounts.some((n) => n > 0)
  ) {
    return amounts.map((n) => roundCur(n, cur))
  }
  const order = values
    .map((value, index) => ({
      index,
      remainder: Math.round((value - result[index]) * 1e9),
    }))
    .sort((a, b) => b.remainder - a.remainder)
  for (let i = 0; i < missing; i++) result[order[i].index]++
  return result.map((value) => value / factor[cur])
}

/**
 * Integer matrix rounding for multi-payer bills. A row is a person's share, a column
 * is the amount advanced by a payer. Every cell must be the floor or ceiling of its
 * exact proportional share. Independent rounding of rows can break the column totals.
 */
export function splitContributions(shares: number[], payments: number[], cur: Currency): number[][] {
  const rows = shares.map((n) => minorUnits(n, cur))
  const columns = payments.map((n) => minorUnits(n, cur))
  const sum = rows.reduce((a, b) => a + b, 0)
  if (!Number.isSafeInteger(sum) || sum <= 0 || columns.reduce((a, b) => a + b, 0) !== sum) {
    throw new RangeError('Cannot allocate unbalanced payment totals')
  }

  // Use exact products: a product of two safe integer minor-unit values can exceed 2^53.
  const denominator = BigInt(sum)
  const needs = rows.slice()
  const available = columns.slice()
  const choices: number[][] = []
  const portions = rows.map((share, i) => {
    const remainders: { column: number; remainder: number }[] = []
    const row = columns.map((paid, j) => {
      const product = BigInt(share) * BigInt(paid)
      const base = Number(product / denominator)
      needs[i] -= base
      available[j] -= base
      const remainder = Number(product % denominator)
      if (remainder) remainders.push({ column: j, remainder })
      return base
    })
    choices.push(remainders.sort((a, b) => b.remainder - a.remainder).map((item) => item.column))
    return row
  })

  // Each remaining unit can only use a cell with a non-zero remainder. If all its
  // columns are full, find an alternating path that relocates a prior spare unit.
  const extras = columns.map(() => new Set<number>())
  function placeUnit(start: number) {
    const previous = new Int32Array(rows.length).fill(-1)
    const owner = new Int32Array(columns.length).fill(-1)
    const queue = [start]
    for (let q = 0; q < queue.length; q++) {
      const row = queue[q]
      for (const column of choices[row]) {
        if (owner[column] !== -1 || extras[column].has(row)) continue
        owner[column] = row
        if (available[column] > 0) {
          available[column]--
          let dest = column
          while (dest !== -1) {
            const i = owner[dest]
            extras[dest].add(i)
            portions[i][dest]++
            dest = previous[i]
            if (dest !== -1) {
              extras[dest].delete(i)
              portions[i][dest]--
            }
          }
          return
        }
        for (const prior of extras[column]) {
          if (prior === start || previous[prior] !== -1) continue
          previous[prior] = column
          queue.push(prior)
        }
      }
    }
    throw new RangeError('Unable to match payment and share totals')
  }
  for (let row = 0; row < rows.length; row++) {
    for (let k = 0; k < needs[row]; k++) placeUnit(row)
  }
  return portions.map((row) => row.map((value) => value / factor[cur]))
}
