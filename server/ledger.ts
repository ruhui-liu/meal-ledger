import rates from '../data/rates.json' with { type: 'json' }
import { outstanding, roundCur, setRateTable } from '../src/calc'
import { applyOp, equal, reconcile, sameLedger, type HistoryEntry } from '../src/storage/changes'
import type { EditRequest, SharedSnapshot, UndoRequest } from '../src/together/contract'
import type { Bill, Ledger, Operation, Payment } from '../src/types'
import { isSafeId, parseLedger } from '../src/validation'
import { fail, type Actor, type Env } from './common'
import { activeAccount, credentials, mediaRefs, sha256, stageMedia } from './files'

const historySize = 40
const encoder = new TextEncoder()
type Entry = Bill | Payment
type Owners = Record<string, string>
type Version = { rev: number; data: Ledger; owners: Owners }
type Head = Version & { author: string; requestHash: string | null }
type Stored = { rev: number; data: string; owners: string }
type Change = { data: Ledger; owners: Owners; message: string; importing?: boolean }
type Index = { rows: Map<string, Entry>; owners: Owners }
type Request = EditRequest | UndoRequest

function conflict(message = '账本已有其他修改，请刷新并核对后重试'): never {
  fail(409, message, 'conflict')
}
function invalid(message = '账本操作格式不正确'): never {
  fail(400, message)
}
function forbidden(): never {
  fail(403, '你没有权限修改这条记录或执行该操作')
}
function object(input: unknown) {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
}
function checked(data: unknown): Ledger {
  try {
    return parseLedger(data)
  } catch (error) {
    invalid(error instanceof Error ? error.message : '账本数据无效')
  }
}
function entries(data: Ledger) {
  return new Map([...data.bills, ...data.payments].map((row) => [row.id, row]))
}
function ordinary(row: Entry) {
  return 'split' in row ? row.kind === 'meal' : !row.settlementGroup && row.creditAmount === undefined
}
function snapshot(version: Version, actor: Actor): SharedSnapshot {
  const { rev, data, owners } = version
  const editable = [...data.bills, ...data.payments]
    .filter((row) => actor.role === 'owner' || (owners[row.id] === actor.id && ordinary(row)))
    .map((row) => row.id)
  return { data, rev, editable }
}
function unpack(row: Stored): Version {
  return { rev: row.rev, data: JSON.parse(row.data) as Ledger, owners: JSON.parse(row.owners) as Owners }
}

export async function headRev(env: Env): Promise<number> {
  return (await env.DB.prepare('SELECT MAX(rev) AS rev FROM ledger_revisions').first<number>('rev')) ?? 0
}

async function head(env: Env, actor: Actor, requestId = ''): Promise<Head> {
  const row = await env.DB.prepare(
    'SELECT r.rev, r.data, r.owners, a.name AS author, ' +
      '(SELECT request_hash FROM ledger_revisions WHERE actor_id = a.id AND request_id = ?) AS requestHash ' +
      'FROM accounts a LEFT JOIN ledger_revisions r ON r.rev = (SELECT MAX(rev) FROM ledger_revisions) ' +
      'WHERE ' +
      activeAccount,
  )
    .bind(requestId, ...credentials(actor))
    .first<Stored & Pick<Head, 'author' | 'requestHash'>>()
  if (!row) fail(403, '此账号已失效或绑定已变更，请重新登录')
  if (!row.rev) fail(503, '共享账本尚未初始化')
  return { ...unpack(row), author: row.author, requestHash: row.requestHash }
}

async function prior(env: Env, current: Head, rev: number): Promise<Version> {
  if (rev === current.rev) return current
  if (rev > current.rev || rev < current.rev - historySize)
    conflict('所选版本已过期，请刷新并核对最新记录')
  const row = await env.DB.prepare(
    'SELECT rev, data, owners FROM ledger_revisions WHERE rev = ? AND data IS NOT NULL',
  )
    .bind(rev)
    .first<Stored>()
  if (!row) conflict('找不到原版本，请刷新后重试')
  return unpack(row)
}

export async function getSnapshot(env: Env, actor: Actor): Promise<SharedSnapshot> {
  return snapshot(await head(env, actor), actor)
}

export async function listHistory(env: Env, actor: Actor, limit: number): Promise<HistoryEntry[]> {
  const identity = credentials(actor)
  const count = Number.isSafeInteger(limit) ? Math.max(0, Math.min(limit, historySize)) : historySize
  const { results } = await env.DB.prepare(
    'SELECT rev, message, author, created_at FROM ledger_revisions WHERE rev > 1 ' +
      'AND EXISTS (SELECT 1 FROM accounts WHERE ' +
      activeAccount +
      ') ORDER BY rev DESC LIMIT ?',
  )
    .bind(...identity, count)
    .all<{ rev: number; message: string; author: string; created_at: string }>()
  if (
    !results.length &&
    !(await env.DB.prepare('SELECT 1 FROM accounts WHERE ' + activeAccount)
      .bind(...identity)
      .first())
  )
    forbidden()
  return results.map(({ rev, message, author, created_at }) => ({
    sha: String(rev),
    parent: String(rev - 1),
    message,
    author,
    date: created_at,
  }))
}

const unboundAccount =
  'SELECT 1 FROM accounts WHERE member_id IS NULL OR member_id NOT IN (SELECT value FROM json_each(?))'
const bindingConflict = () => conflict('有效或已撤销账号绑定的成员不能被删除或停用，请先核对账号绑定')

function serialize(data: Ledger, owners: Owners) {
  const values = [JSON.stringify(data), JSON.stringify(owners), JSON.stringify(mediaRefs(data))]
  // D1 caps each row at 2 MB. Include UTF-8, the ownership map and media
  // index, and leave headroom for the history fields and SQLite record header.
  if (values.reduce((total, value) => total + encoder.encode(value).byteLength, 0) > 1_800_000)
    fail(413, '账本超过当前存储容量，请先导出备份或精简历史数据')
  const active = JSON.stringify(data.members.filter((m) => !m.inactive).map((m) => m.id))
  return { values, active }
}

export async function seedLedger(env: Env, data: Ledger): Promise<void> {
  if (await headRev(env)) return
  const original = checked(data)
  const upload = await stageMedia(original, undefined, true)
  const { values, active } = serialize(original, {})
  await upload(env)
  const result = await env.DB.prepare(
    'INSERT INTO ledger_revisions (rev,data,owners,media,author,message,created_at) ' +
      "SELECT 1,?,?,?,'系统','导入原始账本',? WHERE NOT EXISTS (SELECT 1 FROM ledger_revisions) " +
      'AND NOT EXISTS (' +
      unboundAccount +
      ')',
  )
    .bind(...values, new Date().toISOString(), active)
    .run()
  if (!result.meta.changes && !(await headRev(env))) bindingConflict()
}

// Imports retain historical extension fields. Ordinary member edits accept
// only the editor schema, so oversized metadata cannot bypass media handling.
function memberFields(row: Entry) {
  const common = [
    'id',
    'date',
    'currency',
    'amount',
    'method',
    'note',
    'rate',
    'rateSource',
    'createdAt',
    'createdBy',
    'updatedAt',
  ]
  const allowed = (input: unknown, keys: string[]) => {
    if (!object(input) || Object.keys(input as object).some((k) => !keys.includes(k)))
      invalid('账目中有不支持的字段，请使用最新版编辑器')
  }
  if ('split' in row) {
    allowed(row, [...common, 'kind', 'meal', 'title', 'payer', 'payers', 'split', 'photos'])
    allowed(row.split, ['mode', 'members', 'rounding', 'items', 'values'])
    if (Array.isArray(row.payers)) for (const payer of row.payers) allowed(payer, ['id', 'amount'])
    if (Array.isArray(row.split.items))
      for (const item of row.split.items) allowed(item, ['name', 'price', 'members'])
  } else {
    allowed(row, [...common, 'from', 'to', 'creditCurrency'])
  }
  if (
    (row.rateSource !== undefined && row.rateSource !== 'manual') ||
    (row.rate !== undefined && row.rateSource !== 'manual')
  )
    invalid('手动汇率格式不正确')
  if (JSON.stringify({ ...row, photos: undefined }).length > 64 * 1024)
    fail(413, '单条账目内容过长，请精简后再提交')
}

// A member may submit a single ordinary entry. Creation metadata and ownership
// always come from the authenticated account or the previous stored row.
function entryOp(
  op: Extract<Operation, { t: 'putBill' | 'putPayment' } | { id: string }>,
  before: Index,
  current: Index,
  actor: Actor,
  now: string,
): Operation {
  const put = op.t === 'putBill' || op.t === 'putPayment'
  const value = put ? op.v : undefined
  const id = put ? op.v?.id : op.id
  // The authorization ID must come from exactly the same field as applyOp.
  if (!isSafeId(id) || (put ? !object(value) || 'id' in op : 'v' in op)) invalid()
  const bill = op.t === 'putBill' || op.t === 'delBill'
  const previous = before.rows.get(id)
  const latest = current.rows.get(id)
  if (actor.role === 'member') {
    if (
      (previous && (!ordinary(previous) || before.owners[id] !== actor.id)) ||
      (latest && (!ordinary(latest) || current.owners[id] !== actor.id))
    )
      forbidden()
    if (
      value &&
      (('kind' in value && value.kind !== 'meal') ||
        'creditAmount' in value ||
        'allocations' in value ||
        Object.keys(value).some((key) => key.startsWith('settlement')))
    )
      forbidden()
    if (value) memberFields(value)
  }
  if (previous && bill !== 'split' in previous) conflict('记录编号与另一种账目重复')
  if (!previous && latest) conflict('此记录编号已被使用，请刷新后重试')
  if (!value) {
    if (!previous) conflict('这条记录已不存在')
    return op
  }
  if (previous && 'settlementGroup' in previous) conflict('结算记录只能整组撤销或删除')
  const row = { ...value }
  if (previous) {
    delete row.createdAt
    delete row.createdBy
    if (previous.createdAt !== undefined) row.createdAt = previous.createdAt
    if (previous.createdBy !== undefined) row.createdBy = previous.createdBy
  } else {
    row.createdAt = now
    row.createdBy = actor.memberId
  }
  delete row.updatedAt
  if (previous?.updatedAt !== undefined) row.updatedAt = previous.updatedAt
  if (bill) {
    if (!('split' in row) || !object(row.split)) invalid()
    if (previous && 'split' in previous) {
      if (row.split.rounding !== previous.split.rounding) invalid('不能改变历史账目的分摊精度')
      if (previous.kind !== row.kind) invalid('不能改变账目类型')
    } else {
      if (row.kind !== 'meal') forbidden()
      if (row.split.rounding === undefined) row.split = { ...row.split, rounding: 'minor' }
    }
    if (!equal(row, previous)) row.updatedAt = now
    return { t: 'putBill', v: row }
  }
  if (
    'split' in row ||
    typeof row.amount !== 'number' ||
    (row.currency !== 'JPY' && row.currency !== 'CNY')
  )
    invalid()
  if (previous && row.settlementGroup) conflict('不能把旧还款改为结算记录')
  if (!previous && row.creditAmount !== undefined) invalid('新增还款不能自行指定抵扣金额')
  if (
    (!previous || roundCur(previous.amount, previous.currency) === previous.amount) &&
    roundCur(row.amount, row.currency) !== row.amount
  )
    invalid('还款金额请使用整数日元或保留两位小数的人民币')
  if (!equal(row, previous)) row.updatedAt = now
  return { t: 'putPayment', v: row }
}

function normalize(
  op: Operation,
  before: Version,
  current: Version,
  actor: Actor,
  now: string,
): Operation {
  let count = 0
  const prior = { rows: entries(before.data), owners: before.owners }
  const latest = before === current ? prior : { rows: entries(current.data), owners: current.owners }
  function visit(item: Operation, depth: number): Operation {
    if (!object(item) || depth > 6 || ++count > 512) invalid()
    switch (item.t) {
      case 'putBill':
      case 'putPayment':
      case 'delBill':
      case 'delPayment':
        return entryOp(item, prior, latest, actor, now)
    }
    if (actor.role !== 'owner') forbidden()
    switch (item.t) {
      case 'batch':
        if (!Array.isArray(item.ops) || !item.ops.length) invalid()
        return { t: 'batch', ops: item.ops.map((child) => visit(child, depth + 1)) }
      case 'replaceAll':
        if (depth || !object(item.v)) invalid('备份恢复必须单独提交')
        if (before.rev !== current.rev) conflict('账本已更新，请重新核对备份后再恢复')
        return item
      case 'putMember':
        if (!object(item.v) || !isSafeId(item.v.id)) invalid()
        return item
      case 'delMember':
        if (!isSafeId(item.id)) invalid()
        if (!before.data.members.some((m) => m.id === item.id)) conflict('成员已不存在')
        return item
      case 'setMethods':
        if (!Array.isArray(item.v)) invalid()
        return item
      default:
        invalid()
    }
  }
  return visit(op, 0)
}

function groups(data: Ledger) {
  const result = new Map<string, Payment[]>()
  for (const row of data.payments) {
    if (!row.settlementGroup) continue
    const list = result.get(row.settlementGroup) ?? []
    list.push(row)
    result.set(row.settlementGroup, list)
  }
  return result
}

// parseLedger verifies the group's transfer totals. Also prove that newly
// discharged debts actually exist, at their original rates, on this ledger.
function validateSettlement(before: Ledger, next: Ledger) {
  const old = groups(before)
  const added: Payment[][] = []
  for (const [key, rows] of groups(next)) {
    if (!old.has(key)) added.push(rows)
    else if (!equal(rows, old.get(key))) conflict('结算记录不能被单独修改')
  }
  if (!added.length) return
  const leader = added[0].find((p) => p.allocations?.length)!
  if (
    added.length !== 1 ||
    !equal(before.bills, next.bills) ||
    !equal(
      before.payments,
      next.payments.filter((p) => p.settlementGroup !== leader.settlementGroup),
    )
  )
    conflict('结算必须依据最新账目单独提交')
  if ([...before.bills, ...before.payments].some((r) => r.date > leader.date))
    conflict('结算日期不能早于最后一笔账目')
  setRateTable(rates.rates)
  const all = outstanding(before)
  const lines = leader.allocations!
  const first = lines[0]
  const pair = all.filter(
    (line) =>
      (line.from === first.from && line.to === first.to) ||
      (line.to === first.from && line.from === first.to),
  )
  if (equal(lines, all)) return
  if (
    !leader.settlementSimplified &&
    (equal(lines, pair) ||
      (leader.settlementMode === 'split' &&
        lines.length === 1 &&
        pair.some((line) => equal(line, first))))
  )
    return
  conflict('结算金额与当前欠款不符，请重新计算')
}

// Ownership is a server-side map keyed by entry ID. Imported and historical
// createdBy fields are useful for display but never confer write privileges.
function editedOwners(before: Version, target: Ledger, actor: Actor, importing: boolean) {
  const original = entries(before.data)
  const owners: Owners = {}
  for (const [id, row] of entries(target)) {
    if (!ordinary(row)) continue
    const prior = original.get(id)
    if (!prior || (importing && !equal(row, prior))) owners[id] = actor.id
    else if (before.owners[id]) owners[id] = before.owners[id]
  }
  return owners
}

function merge(before: Version, target: Pick<Version, 'data' | 'owners'>, current: Head) {
  if (before.rev === current.rev) return { data: target.data, owners: target.owners }
  const owners = { ...current.owners }
  for (const id of new Set([...Object.keys(before.owners), ...Object.keys(target.owners)])) {
    const wanted = target.owners[id]
    if (wanted === before.owners[id]) continue
    if (owners[id] !== before.owners[id] && owners[id] !== wanted) conflict()
    if (wanted) owners[id] = wanted
    else delete owners[id]
  }
  try {
    return { data: reconcile(before.data, target.data, current.data), owners }
  } catch (error) {
    conflict(error instanceof Error ? error.message : undefined)
  }
}

async function edit(
  env: Env,
  actor: Actor,
  req: EditRequest,
  current: Head,
  now: string,
): Promise<Change> {
  const before = await prior(env, current, req.baseRev)
  const op = normalize(req.op, before, current, actor, now)
  const importing = op.t === 'replaceAll'
  const data = checked(applyOp(before.data, op))
  if (!importing) validateSettlement(before.data, data)
  const owners = editedOwners(before, data, actor, importing)
  const message = req.message.replace(/\s+/g, ' ').trim().slice(0, 256) || '修改账本'
  return { ...merge(before, { data, owners }, current), message, importing }
}

async function undo(env: Env, req: UndoRequest, current: Head): Promise<Change> {
  if (req.rev <= 1 || req.rev <= current.rev - historySize) conflict('初始账本或过期版本不能撤销')
  const before = await prior(env, current, req.rev)
  const target = await prior(env, current, req.rev - 1)
  return { ...merge(before, target, current), message: '撤销第 ' + req.rev + ' 版的修改' }
}

function requestHash(kind: string, req: Request) {
  if (!object(req) || !isSafeId(req.requestId)) invalid('请求编号无效')
  let json: string
  try {
    json = JSON.stringify([kind, req])
  } catch {
    invalid()
  }
  if (json.length > 16 * 1024 * 1024) fail(413, '请求体过大，请分次保存')
  const bytes = encoder.encode(json)
  if (bytes.byteLength > 16 * 1024 * 1024) fail(413, '请求体过大，请分次保存')
  return sha256(bytes)
}

async function write(
  env: Env,
  actor: Actor,
  req: Request,
  kind: 'edit' | 'undo',
): Promise<SharedSnapshot> {
  const hash = await requestHash(kind, req)
  const now = new Date().toISOString()
  let uploaded = false
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await head(env, actor, req.requestId)
    if (current.requestHash) {
      if (current.requestHash !== hash) conflict('同一请求编号已用于其他修改')
      return snapshot(current, actor)
    }
    if (attempt === 2) conflict()
    const change =
      kind === 'edit'
        ? await edit(env, actor, req as EditRequest, current, now)
        : await undo(env, req as UndoRequest, current)
    if (sameLedger(current.data, change.data) && equal(current.owners, change.owners)) {
      if (kind === 'undo') conflict('本次修改已被撤销或不再生效')
      return snapshot(current, actor)
    }
    const data = { ...change.data, updatedAt: now }
    const upload = kind === 'edit' ? await stageMedia(data, current.data, change.importing) : undefined
    const { values, active } = serialize(data, change.owners)
    if (
      !equal(current.data.members, data.members) &&
      (await env.DB.prepare(unboundAccount + ' LIMIT 1')
        .bind(active)
        .first())
    )
      bindingConflict()
    // The payload is unchanged when a CAS retries. Newly uploaded objects
    // are immutable, so another R2 request per attachment is unnecessary.
    if (upload && !uploaded) {
      await upload(env)
      uploaded = true
    }
    const rev = current.rev + 1
    // D1 batches are transactional. Re-check the author, every binding
    // (including revoked accounts) and the CAS in the actual INSERT.
    const insert = env.DB.prepare(
      'INSERT INTO ledger_revisions (rev,data,owners,media,actor_id,request_id,request_hash,author,message,created_at) ' +
        'SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT MAX(rev) FROM ledger_revisions) = ? ' +
        'AND EXISTS (SELECT 1 FROM accounts WHERE ' +
        activeAccount +
        ') ' +
        'AND NOT EXISTS (' +
        unboundAccount +
        ') ' +
        'AND NOT EXISTS (SELECT 1 FROM ledger_revisions WHERE actor_id = ? AND request_id = ?)',
    ).bind(
      rev,
      ...values,
      actor.id,
      req.requestId,
      hash,
      current.author,
      change.message,
      now,
      current.rev,
      ...credentials(actor),
      active,
      actor.id,
      req.requestId,
    )
    const expire = env.DB.prepare(
      'UPDATE ledger_revisions SET data=NULL,owners=NULL,media=NULL WHERE rev=? AND rev>1 ' +
        'AND EXISTS (SELECT 1 FROM ledger_revisions WHERE rev=? AND actor_id=? AND request_id=?)',
    ).bind(rev - historySize - 1, rev, actor.id, req.requestId)
    const [result] = await env.DB.batch([insert, expire])
    if (result.meta.changes) return snapshot({ rev, data, owners: change.owners }, actor)
    // Another editor won the CAS. Re-read the account and idempotency receipt,
    // then rebase once if the two changes are independent.
  }
  conflict()
}

export async function commitEdit(env: Env, actor: Actor, req: EditRequest): Promise<SharedSnapshot> {
  if (!req || !Number.isSafeInteger(req.baseRev) || req.baseRev < 1 || typeof req.message !== 'string')
    invalid()
  return write(env, actor, req, 'edit')
}

export async function undoEdit(env: Env, actor: Actor, req: UndoRequest): Promise<SharedSnapshot> {
  if (actor?.role !== 'owner') forbidden()
  if (!req || !Number.isSafeInteger(req.rev) || req.rev < 1) invalid()
  return write(env, actor, req, 'undo')
}
