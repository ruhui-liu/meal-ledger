import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import worker from '../server'
import bootstrap from '../server/bootstrap'
import { randomToken } from '../server/access'
import { seedLedger } from '../server/ledger'
import { harness, ledger, owner, request, bill } from './together-ledger-harness'
import type { AccessList, InviteSecret, SessionInfo } from '../src/together/contract'

const origin = 'https://example.org'
let db: ReturnType<typeof harness>
const mail = (user: string) => user + '@example.org'
function send(
  user: string,
  path: string,
  body?: unknown,
  accountId = '',
  headers: Record<string, string> = {},
) {
  return worker.fetch(
    new Request(origin + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Onigiri': 'together',
        'X-Onigiri-Account': accountId,
        ...(user
          ? { 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': mail(user) }
          : {}),
        ...headers,
      },
    }),
    db.env,
  )
}
const admin = (path: string, body?: unknown) => send('admin', path, body, owner.id)
async function ok<T>(r: Promise<Response>) {
  const result = await r
  const data = await result.json()
  expect(result.status, JSON.stringify(data).slice(0, 128)).toBe(200)
  return data as T
}
const issue = (memberId = '', email?: string) => ok<InviteSecret>(admin('/invites', { memberId, email }))
const login = (who: string) => ok<SessionInfo>(send(who, '/session', {}))
const join = (who: string, invite: InviteSecret, extra = {}) =>
  ok<SessionInfo>(send(who, '/join', { token: invite.token, ...extra }))
const list = () => ok<AccessList>(admin('/manage'))

beforeEach(async () => {
  db = harness()
  db.DB.account(owner)
  await seedLedger(db.env, ledger())
})

describe('ChatGPT identities and one-time owner bootstrap', () => {
  it('uses a separate, private import entrypoint and verifies a stored initial snapshot', async () => {
    db = harness()
    const key = 'x'.repeat(64)
    db.env.SETUP_KEY = key
    const body = {
      owner: 'a',
      email: mail('admin'),
      ledger: ledger(),
      media: {},
      groupToken: randomToken(),
    }
    const init = (value = key, data = body) =>
      bootstrap.fetch(
        new Request(origin + '/api/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Onigiri-Setup': value },
          body: JSON.stringify(data),
        }),
        db.env,
      )
    expect((await init('incorrect')).status).toBe(404)
    expect((await send('', '/setup', body, '', { 'X-Onigiri-Setup': key })).status).toBe(401)
    expect(await ok(init())).toMatchObject({ rev: 1, members: 4, bills: 0, payments: 0 })
    const actual = (await login('admin')).account!
    expect(actual.role).toBe('owner')
    expect((await init()).status).toBe(409)
    expect((await ok<AccessList>(send('admin', '/manage', undefined, actual.id))).invites).toHaveLength(
      1,
    )
    expect(
      (await join('bob', { token: body.groupToken } as InviteSecret, { name: '阿巴' })).waiting,
    ).toBeDefined()
  })
  it.runIf(!!process.env.MEAL_LEDGER_FORM_HISTORY)(
    'checks every original attachment and the full original ledger against cloud readback',
    async () => {
      db = harness()
      const key = 'x'.repeat(64)
      db.env.SETUP_KEY = key
      const original = JSON.parse(readFileSync('data/ledger.json', 'utf8'))
      const media: Record<string, { bytes: string; hash: string }> = {}
      const references = new Set<string>(
        JSON.stringify(original).match(/media\/(?:qr|receipts)\/[\w-]+\.jpg/g) ?? [],
      )
      for (const ref of references) {
        const raw = readFileSync('data/' + ref)
        media[ref] = {
          bytes: raw.toString('base64'),
          hash: createHash('sha256').update(raw).digest('hex'),
        }
      }
      const res = await ok<{ verified: Record<string, string> }>(
        bootstrap.fetch(
          new Request(origin + '/api/setup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Onigiri-Setup': key },
            body: JSON.stringify({
              owner: original.members[0].id,
              email: mail('admin'),
              ledger: original,
              media,
            }),
          }),
          db.env,
        ),
      )
      expect(Object.keys(res.verified)).toHaveLength(references.size)
      const account = (await login('admin')).account!
      expect(
        (await ok<{ data: unknown }>(send('admin', '/ledger', undefined, account.id))).data,
      ).toEqual(original)
    },
  )
  it('never accepts claimed identities, wrong sessions or service-only traffic', async () => {
    expect(await login('')).toEqual({ account: null, signedIn: false })
    expect(
      (await ok<SessionInfo>(send('guest', '/session', { email: mail('admin'), role: 'owner' })))
        .account,
    ).toBeNull()
    for (const user of ['', 'guest'])
      for (const path of ['/ledger', '/manage', '/rev', '/history', '/media/receipts/test.jpg']) {
        const res = await send(user, path, undefined, owner.id)
        expect(res.status).toBe(401)
        expect(res.headers.get('cache-control')).toContain('no-store')
        expect(await res.text()).not.toContain(owner.name)
      }
    const info = await login('admin')
    expect(info.account).toMatchObject(owner)
    expect((await send('admin', '/ledger')).status).toBe(401)
    expect((await send('admin', '/ledger', undefined, 'old-id')).status).toBe(401)
    expect((await admin('/ledger')).status).toBe(200)
    const changed = await ok<SessionInfo>(
      send('admin', '/session', {}, '', { 'oai-authenticated-user-email': 'new@example.org' }),
    )
    expect(changed.account?.id).toBe(owner.id)
    const other = await ok<SessionInfo>(
      send('another', '/session', {}, '', { 'oai-authenticated-user-email': mail('admin') }),
    )
    expect(other.account).toBeNull()
    expect(JSON.stringify(info)).not.toContain('subject')
  })
  it('enforces same-origin JSON, bounded inputs, no CORS and no public files', async () => {
    await login('admin')
    const badHeaders: Record<string, string>[] = [
      { Origin: 'https://outside.example' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'X-Onigiri': 'missing' },
      { Origin: '' },
      { Origin: 'null', 'Sec-Fetch-Site': 'same-origin' },
    ]
    for (const headers of badHeaders) {
      const response = await send('admin', '/invites', { memberId: 'b' }, owner.id, headers)
      expect(response.status).toBe(403)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
    expect(
      (await send('admin', '/invites', {}, owner.id, { 'Content-Type': 'text/plain' })).status,
    ).toBe(415)
    expect((await admin('/invites', { memberId: 'a'.repeat(5000) })).status).toBe(413)
    expect((await admin('/invites', [])).status).toBe(400)
    for (const path of ['/data/ledger.json', '/data/media/receipts/photo.jpg', '/media/qr/qr.jpg']) {
      expect((await worker.fetch(new Request(origin + path), db.env)).status).toBe(404)
    }
  })
})

describe('Single-person invitations', () => {
  beforeEach(async () => {
    await login('admin')
  })
  it('binds exactly once, accepts only the specified email and never stores a usable token', async () => {
    const invite = await issue('b', 'BoB@example.org')
    expect((await send('', '/preview', invite)).status).toBe(401)
    expect((await send('cat', '/preview', invite)).status).toBe(403)
    expect((await send('cat', '/join', invite)).status).toBe(403)
    expect(await ok(send('bob', '/preview', invite))).toEqual({
      memberName: '成员二',
      expires: invite.expires,
    })
    const info = await join('bob', invite, { memberId: 'a', role: 'owner' })
    expect(info.account).toMatchObject({ role: 'member', memberId: 'b' })
    expect((await send('cat', '/join', invite)).status).toBe(410)
    const access = await list()
    expect(access.invites).toHaveLength(0)
    expect(access.accounts).toHaveLength(2)
    expect(JSON.stringify(access)).not.toContain(invite.token)
    expect(JSON.stringify(db.DB.sql.prepare('SELECT * FROM invitations').all())).not.toContain(
      invite.token,
    )
    expect((await admin('/invites', { memberId: 'b' })).status).toBe(409)
    expect((await admin('/invites', { memberId: 'missing' })).status).toBe(409)
  })
  it('rejects reuse, stale codes, conflicting invitations, removed users and member escalation', async () => {
    const old = await issue('b')
    const next = await issue('b')
    expect((await send('cat', '/join', old)).status).toBe(410)
    const competing = await Promise.all(['bob', 'cat'].map((user) => send(user, '/join', next)))
    expect(competing.map((x) => x.status).sort()).toEqual([200, 410])
    const winner = competing[0].ok ? 'bob' : 'cat'
    const id = (await login(winner)).account!.id
    const asMember = (path: string, body?: unknown) => send(winner, path, body, id)
    expect((await asMember('/manage')).status).toBe(403)
    for (const path of ['/invites', '/approve', '/deny', '/revoke', '/remove'])
      expect((await asMember(path, { id: owner.id })).status).toBe(403)
    expect((await asMember('/edits', request(1, { t: 'putBill', v: bill('new-one') }))).status).toBe(200)
    expect((await admin('/remove', { id: owner.id })).status).toBe(409)
    await ok(admin('/remove', { id }))
    expect((await login(winner)).account).toBeNull()
    expect((await asMember('/rev')).status).toBe(401)
    expect((await asMember('/ledger')).status).toBe(401)
    expect((await asMember('/edits', request(2, { t: 'delBill', id: 'new-one' }))).status).toBe(401)
    const replacement = (await join('replacement', await issue('b'))).account!
    expect(
      (await send('replacement', '/edits', request(2, { t: 'delBill', id: 'new-one' }), replacement.id))
        .status,
    ).toBe(403)
  })
  it('rechecks expiry, membership and revocation at the time of the transaction', async () => {
    const invite = await issue('c')
    db.DB.sql.prepare('UPDATE invitations SET expires=0').run()
    expect((await send('bob', '/join', invite)).status).toBe(410)
    const race = await issue('b')
    db.DB.beforeBatch = () => {
      db.DB.sql.prepare('UPDATE invitations SET revoked=1').run()
    }
    expect((await send('bob', '/join', race)).status).toBe(410)
    expect((await list()).accounts).toHaveLength(1)
    const cancelled = await issue('c')
    await ok(admin('/revoke', { id: cancelled.id }))
    expect((await send('bob', '/join', cancelled)).status).toBe(410)
  })
})

describe('Table QR with explicit approval', () => {
  beforeEach(async () => {
    await login('admin')
  })
  it('gives no read access before the owner binds the applicant, closes competing direct invites', async () => {
    const table = await issue()
    const personal = await issue('c')
    expect(await ok(send('bob', '/preview', table))).toEqual({ expires: table.expires })
    const waiting = await join('bob', table, { name: '阿博', memberId: 'a', role: 'owner' })
    expect(waiting.waiting?.name).toBe('阿博')
    expect(waiting.account).toBeNull()
    expect((await send('bob', '/ledger', undefined, owner.id)).status).toBe(401)
    const again = await join('bob', table, { name: '新名字' })
    expect(again.waiting?.id).toBe(waiting.waiting!.id)
    const cat = await join('cat', table, { name: '小猫' })
    const requests = (await list()).requests
    expect(requests).toHaveLength(2)
    expect(await ok(admin('/rev'))).toMatchObject({ pending: 2 })
    const id = waiting.waiting!.id
    expect((await admin('/approve', { id, memberId: 'a' })).status).toBe(409)
    await ok(admin('/approve', { id, memberId: 'c' }))
    expect((await login('bob')).account?.memberId).toBe('c')
    expect((await send('test', '/join', personal)).status).toBe(410)
    expect((await admin('/approve', { id, memberId: 'd' })).status).toBe(410)
    await ok(admin('/deny', { id: cat.waiting!.id }))
    expect((await login('cat')).waiting).toBeUndefined()
    expect((await login('cat')).account).toBeNull()
  })
  it('allows withdrawal only by the applicant and cancels pending requests on revocation', async () => {
    const table = await issue()
    const bob = (await join('bob', table, { name: '鲍勃' })).waiting!
    await ok(send('cat', '/withdraw', { id: bob.id }))
    expect((await list()).requests).toHaveLength(1)
    await ok(send('bob', '/withdraw', { id: bob.id }))
    expect((await list()).requests).toHaveLength(0)
    const cat = (await join('cat', table, { name: '小猫' })).waiting!
    await ok(admin('/revoke', { id: table.id }))
    expect((await list()).requests).toHaveLength(0)
    expect((await admin('/approve', { id: cat.id, memberId: 'c' })).status).toBe(410)
    expect((await login('cat')).waiting).toBeUndefined()
  })
})

it('reopens the same active group code for the owner only and expires it on rotation', async () => {
  db.env.GROUP_QR_KEY = crypto.randomUUID() + crypto.randomUUID()
  await login('admin')
  const first = await issue()
  const same = await ok<InviteSecret>(admin('/group-code', { id: first.id }))
  expect(same.token).toBe(first.token)
  expect(JSON.stringify(await list())).not.toContain(first.token)
  expect((await join('bob', same, { name: '朋友' })).waiting).toBeDefined()
  const direct = await issue('c')
  expect((await admin('/group-code', { id: direct.id })).status).toBe(410)
  const member = (await join('cat', direct)).account!
  expect((await send('cat', '/group-code', { id: first.id }, member.id)).status).toBe(403)
  const updated = await issue()
  expect((await send('other', '/join', { token: first.token, name: 'other' })).status).toBe(410)
  expect((await admin('/group-code', { id: first.id })).status).toBe(410)
  expect((await login('bob')).waiting).toBeUndefined()
  await ok(admin('/revoke', { id: updated.id }))
  expect((await send('other', '/preview', updated)).status).toBe(410)
})
