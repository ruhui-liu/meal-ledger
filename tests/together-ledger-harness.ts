import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Actor, Env } from '../server/common'
import type { EditRequest } from '../src/together/contract'
import type { Bill, Ledger, Operation, Payment } from '../src/types'

// Execute the production SQL, including its conditional INSERT, in SQLite.
// The shim implements only the D1 calls used by these modules.
class Statement {
  constructor(
    private sql: DatabaseSync,
    private text: string,
    private values: SQLInputValue[] = [],
  ) {
    if (text.length > 100000 || values.length > 100) throw new Error('D1 statement limit')
  }
  bind(...values: SQLInputValue[]) {
    return new Statement(this.sql, this.text, values)
  }
  async first(column?: string) {
    const row = this.sql.prepare(this.text).get(...this.values)
    return column ? (row?.[column] ?? null) : (row ?? null)
  }
  async all() {
    return this.execute()
  }
  execute() {
    const statement = this.sql.prepare(this.text)
    if (statement.columns().length) {
      const results = statement.all(...this.values)
      const changes = /^\s*SELECT\b/i.test(this.text)
        ? 0
        : this.sql.prepare('SELECT changes() AS n').get()?.n
      return { success: true, meta: { changes }, results }
    }
    return { success: true, meta: statement.run(...this.values), results: [] }
  }
  async run() {
    return this.execute()
  }
}

export class LocalD1 {
  readonly sql = new DatabaseSync(':memory:')
  beforeBatch?: () => void
  constructor() {
    for (const name of ['0000_access', '0001_ledger', '0002_identity']) {
      const migration = readFileSync(new URL('../drizzle/' + name + '.sql', import.meta.url), 'utf8')
      for (const text of migration.split('--> statement-breakpoint')) this.sql.exec(text)
    }
  }
  prepare(text: string) {
    return new Statement(this.sql, text)
  }
  async batch(queries: Statement[]) {
    const hook = this.beforeBatch
    this.beforeBatch = undefined
    hook?.()
    this.sql.exec('BEGIN')
    try {
      const results = queries.map((q) => q.execute())
      this.sql.exec('COMMIT')
      return results
    } catch (error) {
      this.sql.exec('ROLLBACK')
      throw error
    }
  }
  account(actor: Actor, active = true) {
    this.sql
      .prepare(
        'INSERT INTO accounts (id,member_id,name,email,role,active,joined) VALUES (?,?,?,?,?,?,?)',
      )
      .run(
        actor.id,
        actor.memberId,
        actor.name,
        actor.id + '@example.org',
        actor.role,
        Number(active),
        Date.now(),
      )
  }
}

class LocalBucket {
  readonly items = new Map<string, Uint8Array<ArrayBuffer>>()
  reads = 0
  writes = 0
  async head(key: string) {
    const value = this.items.get(key)
    return value ? { key, size: value.byteLength } : null
  }
  async get(key: string) {
    this.reads++
    const value = this.items.get(key)
    return value ? { key, body: new Response(value).body, size: value.byteLength } : null
  }
  async put(
    key: string,
    value: Uint8Array | ArrayBuffer | Blob | string | ReadableStream,
    options?: { onlyIf?: { etagDoesNotMatch?: string } },
  ) {
    if (options?.onlyIf?.etagDoesNotMatch === '*' && this.items.has(key)) return null
    this.writes++
    this.items.set(
      key,
      value instanceof Uint8Array
        ? new Uint8Array(value)
        : new Uint8Array(await new Response(value).arrayBuffer()),
    )
    return this.head(key)
  }
}

export const owner: Actor = { id: 'admin', memberId: 'a', role: 'owner', name: '管理员' }
export const bob: Actor = { id: 'acct_b', memberId: 'b', role: 'member', name: '成员二' }
export const cat: Actor = { id: 'acct_c', memberId: 'c', role: 'member', name: '成员三' }
export const disabled: Actor = { id: 'acct_d', memberId: 'd', role: 'member', name: '已撤销' }
export function harness() {
  const DB = new LocalD1()
  const BUCKET = new LocalBucket()
  const env = { DB, BUCKET } as unknown as Env
  return { env, DB, BUCKET }
}
export function ledger(): Ledger {
  return {
    version: 1,
    members: [owner, bob, cat, disabled].map(({ memberId: id, name }) => ({ id, name, short: id })),
    methods: ['现金'],
    bills: [],
    payments: [],
  }
}
export function bill(id: string, extra: Partial<Bill> = {}): Bill {
  return {
    id,
    kind: 'meal',
    date: '2026-11-01',
    title: '午餐 ' + id,
    meal: '午餐',
    currency: 'JPY',
    amount: 1000,
    payer: 'a',
    split: { mode: 'equal', members: ['b'], rounding: 'minor' },
    method: '现金',
    note: '',
    ...extra,
  }
}
export function pay(id: string, extra: Partial<Payment> = {}): Payment {
  return {
    id,
    date: '2026-11-02',
    currency: 'JPY',
    amount: 500,
    from: 'b',
    to: 'a',
    method: '现金',
    note: '',
    ...extra,
  }
}
export function request(
  baseRev: number,
  op: Operation,
  requestId = crypto.randomUUID() as string,
): EditRequest {
  return { baseRev, op, requestId, message: '账本修改' }
}
