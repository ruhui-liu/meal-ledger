export type Currency = 'JPY' | 'CNY'
export type Mode = Currency | 'split'
export type Language = 'zh' | 'en'
export type Rates = Record<string, number>
export type SplitMode = 'equal' | 'amount' | 'items' | 'ratio'
export interface Member {
  id: string
  name: string
  short: string
  color?: string
  avatar?: string
  qr?: Record<string, string>
  inactive?: boolean
}
export interface Item {
  name: string
  price: number
  members: string[]
}
export interface Split {
  mode: SplitMode
  members: string[]
  /** New bills distribute whole minor units. Absent for historical fractional shares. */
  rounding?: 'minor'
  values?: Record<string, number>
  items?: Item[]
}
export interface Entry {
  id: string
  date: string
  currency: Currency
  amount: number
  method: string
  note: string
  rate?: number
  rateSource?: string
  createdAt?: string
  createdBy?: string
  updatedAt?: string
}
export interface Bill extends Entry {
  kind: 'meal' | 'carry'
  meal: string
  title: string
  payer: string
  payers?: { id: string; amount: number }[]
  split: Split
  photos?: string[]
}
export interface SettlementAllocation {
  from: string
  to: string
  currency: Currency
  amount: number
  /** Weighted rate of the source debts, frozen when the group is confirmed. */
  rate: number
}
export interface Payment extends Entry {
  from: string
  to: string
  creditCurrency?: Currency
  creditAmount?: number
  /** Explicit settlement. Actual payment and the exact source debts can differ after conversion or rounding. */
  allocations?: SettlementAllocation[]
  settlementGroup?: string
  settlementSize?: number
  settlementMode?: Mode
  settlementSimplified?: boolean
}
export interface Ledger {
  version: number
  members: Member[]
  methods: string[]
  bills: Bill[]
  payments: Payment[]
  createdAt?: string
  updatedAt?: string
}
export interface LedgerInfo {
  id: string
  name: string
  hidden?: boolean
  createdAt?: string
}
export type Operation =
  | { t: 'putBill'; v: Bill }
  | { t: 'putPayment'; v: Payment }
  | { t: 'putMember'; v: Member }
  | { t: 'delBill' | 'delPayment' | 'delMember'; id: string }
  | { t: 'setMethods'; v: string[] }
  | { t: 'replaceAll'; v: Ledger }
  | { t: 'batch'; ops: Operation[] }
