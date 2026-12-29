import type {
  AccessList,
  InviteInfo,
  InvitePreview,
  InviteSecret,
  LoginInfo,
  SessionInfo,
} from '../src/together/contract'
import { isSafeId } from '../src/validation'
import { fail, type Env } from './common'
import { sha256 } from './files'

type Identity = { subject: string; email: string }
type Body = Record<string, unknown>
const hour = 3600000
const encoder = new TextEncoder()
const digest = (value: string) => sha256(encoder.encode(value))
const current = `json_each((SELECT data FROM ledger_revisions ORDER BY rev DESC LIMIT 1), '$.members') AS m`
const available = `json_extract(m.value,'$.id')=? AND COALESCE(json_extract(m.value,'$.inactive'),0)=0
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.active=1 AND a.member_id=json_extract(m.value,'$.id'))`
const live = 'i.consumed IS NULL AND i.revoked IS NULL AND i.expires>?'
const pending = `p.status='pending' AND p.expires>? AND i.revoked IS NULL`
const accountColumns = 'id,member_id AS memberId,name,role,email'

function expired(): never {
  fail(410, '这个邀请已失效，请联系管理员索取新邀请。', 'expired')
}

function invalid(): never {
  fail(400, '请检查填写的信息。', 'input')
}

export function sessionError(): never {
  fail(401, '当前账号尚未加入账本或已退出，请重新登录。', 'session')
}

export function emailAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 254) invalid()
  const email = value.trim().toLowerCase()
  if (!/^[^\s@,\x00-\x1f]+@[^\s@,\x00-\x1f]+\.[^\s@,\x00-\x1f]+$/.test(email)) invalid()
  return email
}

// Sites dispatch strips client-supplied identity headers and supplies these
// two values only after successful Sign in with ChatGPT. This worker must
// never be served behind a proxy that accepts them from a browser.
export async function identity(request: Request): Promise<Identity | null> {
  const id = request.headers.get('oai-authenticated-user-id')
  const email = request.headers.get('oai-authenticated-user-email')
  if (!id || !email) return null
  return { subject: await digest('sites/v1:' + id), email: emailAddress(email) }
}

export async function account(env: Env, who: Identity): Promise<LoginInfo | null> {
  const row = await env.DB.prepare(
    'SELECT ' + accountColumns + ' FROM accounts WHERE active=1 AND subject=?',
  )
    .bind(who.subject)
    .first<LoginInfo>()
  return row ? { ...row, email: who.email } : null
}

export async function session(env: Env, who: Identity | null): Promise<SessionInfo> {
  if (!who) return { signedIn: false, account: null }
  let actor = await account(env, who)
  if (!actor) {
    // Only the pre-provisioned owner is bound via a verified address, once.
    // Subsequent logins, including after an address change, use the Sites ID.
    const result = await env.DB.prepare(
      `UPDATE accounts SET subject=? WHERE role='owner' AND
      active=1 AND subject IS NULL AND email=?`,
    )
      .bind(who.subject, who.email)
      .run()
    if (result.meta.changes) actor = await account(env, who)
  }
  const info: SessionInfo = { signedIn: true, email: who.email, account: actor }
  if (!actor) {
    const waiting = await env.DB.prepare(
      `SELECT p.id,p.guest_name AS name,p.expires
      FROM applications p JOIN invitations i ON i.id=p.invite_id WHERE p.subject=? AND ${pending}
      ORDER BY p.submitted DESC LIMIT 1`,
    )
      .bind(who.subject, Date.now())
      .first<SessionInfo['waiting']>()
    if (waiting) info.waiting = waiting
  }
  return info
}

export function requireOwner(actor: LoginInfo) {
  if (actor.role !== 'owner') fail(403, '仅账本管理员可以管理邀请和账号。', 'owner')
}

function member(value: unknown) {
  if (!isSafeId(value)) invalid()
  return value
}

export async function manage(env: Env, actor: LoginInfo): Promise<AccessList> {
  requireOwner(actor)
  const now = Date.now()
  const [accounts, invites, requests] = await env.DB.batch([
    env.DB.prepare(`SELECT ${accountColumns},joined FROM accounts WHERE active=1 ORDER BY joined`),
    env.DB.prepare(
      `SELECT i.id,i.member_id AS memberId,i.email,i.expires FROM invitations i
        WHERE ${live} ORDER BY i.issued DESC`,
    ).bind(now),
    env.DB.prepare(
      `SELECT p.id,p.email,p.guest_name AS name,p.submitted,p.expires
        FROM applications p JOIN invitations i ON p.invite_id=i.id WHERE ${pending} ORDER BY p.submitted`,
    ).bind(now),
  ])
  return {
    groupAvailable: !!env.GROUP_QR_KEY,
    accounts: accounts.results,
    invites: invites.results,
    requests: requests.results,
  } as AccessList
}

export async function requestsCount(env: Env) {
  return (
    (await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM applications p JOIN invitations i
    ON p.invite_id=i.id WHERE ${pending}`,
    )
      .bind(Date.now())
      .first<number>('n')) ?? 0
  )
}

export function randomToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)))
}
function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

// The owner can reopen a group QR on another device without rotating it.
// Its opaque token is bound to a fresh random nonce for this invitation.
// Membership still requires an explicit approval. Personal codes are never
// reissued by this endpoint and are stored only as one-way digests.
const groupMessage = (nonce: string) => encoder.encode('onigiri/group/v1:' + nonce)
async function groupKey(env: Env) {
  if (!env.GROUP_QR_KEY || env.GROUP_QR_KEY.length < 43) fail(503, '聚餐码暂时无法打开，请联系管理员。')
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(env.GROUP_QR_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}
async function groupToken(env: Env, nonce: string) {
  return base64Url(
    new Uint8Array(await crypto.subtle.sign('HMAC', await groupKey(env), groupMessage(nonce))),
  )
}
async function activeGroup(env: Env) {
  return env.DB.prepare(
    `SELECT i.id,i.member_id AS memberId,i.expires,i.digest FROM invitations i
    WHERE member_id='' AND ${live} ORDER BY issued DESC LIMIT 1`,
  )
    .bind(Date.now())
    .first<InviteInfo & { digest: string }>()
}
export async function reopenGroup(env: Env, actor: LoginInfo, body: Body): Promise<InviteSecret> {
  requireOwner(actor)
  const group = await activeGroup(env)
  if (!group || group.id !== body.id) expired()
  return {
    id: group.id,
    memberId: '',
    expires: group.expires,
    token: await groupToken(env, group.digest),
  }
}

// A direct invitation binds exactly one active ledger member. Group codes
// never grant access, even when scanned by a signed-in user.
export async function issue(
  env: Env,
  actor: LoginInfo,
  body: Body,
  token = randomToken(),
): Promise<InviteSecret> {
  requireOwner(actor)
  const memberId = body.memberId === '' ? '' : member(body.memberId)
  const email = body.email ? emailAddress(body.email) : null
  if (email && !memberId) invalid()
  const lifetime = body.hours ?? (memberId ? 24 : 2)
  if (
    typeof lifetime !== 'number' ||
    ![1, 2, 24, 72, 168].includes(lifetime) ||
    (memberId && lifetime > 72)
  )
    invalid()
  const id = crypto.randomUUID()
  const now = Date.now()
  const expires = now + lifetime * hour
  const hash = await digest(token)
  // Regeneration cancels the old code only if its replacement was created.
  // Requests tied to a cancelled group code are cancelled with it.
  const [created] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO invitations (id,digest,member_id,email,issued,expires)
      SELECT ?,?,?,?,?,? WHERE (?='' OR EXISTS (SELECT 1 FROM ${current} WHERE ${available}))
      AND NOT EXISTS(SELECT 1 FROM accounts WHERE active=1 AND email=?)`,
    ).bind(id, hash, memberId, email, now, expires, memberId, memberId, email),
    env.DB.prepare(
      `UPDATE invitations SET revoked=? WHERE member_id=? AND id<>? AND revoked IS NULL
      AND consumed IS NULL AND expires>? AND EXISTS (SELECT 1 FROM invitations WHERE id=?)`,
    ).bind(now, memberId, id, now, id),
    env.DB.prepare(`UPDATE applications SET status='denied' WHERE status='pending' AND invite_id IN
      (SELECT id FROM invitations WHERE revoked IS NOT NULL)`),
    env.DB.prepare(`DELETE FROM applications WHERE expires < ? OR status='denied'`).bind(
      now - 24 * hour,
    ),
    env.DB.prepare(
      `DELETE FROM invitations WHERE expires < ?
      AND NOT EXISTS (SELECT 1 FROM applications WHERE invite_id=invitations.id)`,
    ).bind(now - 7 * 24 * hour),
  ])
  if (!created.meta.changes) fail(409, '该成员或邮箱已被绑定，或成员已停用，请刷新后重试。', 'bound')
  return {
    id,
    memberId,
    email,
    token: !memberId && env.GROUP_QR_KEY ? await groupToken(env, hash) : token,
    expires,
  }
}

type InviteRow = InviteInfo & { memberName: string | null }

async function lookup(env: Env, who: Identity, body: Body) {
  if (typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) expired()
  const hash = await digest(body.token)
  const invite = await env.DB.prepare(
    `SELECT i.id,i.member_id AS memberId,i.email,i.expires,
    (SELECT json_extract(m.value,'$.name') FROM ${current} WHERE json_extract(m.value,'$.id')=i.member_id
      AND COALESCE(json_extract(m.value,'$.inactive'),0)=0) AS memberName
    FROM invitations i WHERE i.digest=? AND ${live}`,
  )
    .bind(hash, Date.now())
    .first<InviteRow>()
  if (env.GROUP_QR_KEY && !invite?.memberId) {
    const group = await activeGroup(env)
    if (!group) expired()
    const signature = Uint8Array.from(
      atob(body.token.replaceAll('-', '+').replaceAll('_', '/') + '='),
      (v) => v.charCodeAt(0),
    )
    if (
      base64Url(signature) !== body.token ||
      !(await crypto.subtle.verify('HMAC', await groupKey(env), signature, groupMessage(group.digest)))
    )
      expired()
    return { id: group.id, memberId: '', expires: group.expires, memberName: null }
  }
  if (!invite || (invite.memberId && !invite.memberName)) expired()
  if (invite.email && invite.email !== who.email)
    fail(403, '这个邀请限定了其他邮箱，请使用受邀的 ChatGPT 账号。', 'email')
  return invite
}

export async function preview(env: Env, who: Identity, body: Body): Promise<InvitePreview> {
  const invite = await lookup(env, who, body)
  return { expires: invite.expires, memberName: invite.memberName ?? undefined }
}

function newAccount(
  env: Env,
  id: string,
  who: Identity,
  memberId: string,
  now: number,
  condition: string,
  values: (string | number)[],
) {
  // Check both the invitation and the latest ledger membership in the INSERT,
  // with unique active indexes for the subject, email and member.
  return env.DB.prepare(
    `INSERT OR IGNORE INTO accounts(id,member_id,name,email,role,joined,subject)
    SELECT ?,?,json_extract(m.value,'$.name'),?,'member',?,? FROM ${current}
    WHERE ${available} AND EXISTS (${condition})`,
  ).bind(id, memberId, who.email, now, who.subject, memberId, ...values)
}

function closeInvites(env: Env, id: string, now: number) {
  return env.DB.prepare(
    `UPDATE invitations SET revoked=? WHERE revoked IS NULL AND consumed IS NULL
    AND member_id=(SELECT member_id FROM accounts WHERE id=?)`,
  ).bind(now, id)
}

function closeApplications(env: Env, id: string) {
  return env.DB.prepare(
    `UPDATE applications SET status='denied' WHERE status='pending'
    AND subject=(SELECT subject FROM accounts WHERE id=?)`,
  ).bind(id)
}

export async function join(env: Env, who: Identity, body: Body): Promise<SessionInfo> {
  const invite = await lookup(env, who, body)
  const now = Date.now()
  const id = crypto.randomUUID()
  if (invite.memberId) {
    const [created] = await env.DB.batch([
      newAccount(
        env,
        id,
        who,
        invite.memberId,
        now,
        `SELECT 1 FROM invitations i WHERE i.id=? AND i.member_id=? AND (i.email IS NULL OR i.email=?) AND ${live}`,
        [invite.id, invite.memberId, who.email, now],
      ),
      env.DB.prepare(
        `UPDATE invitations SET consumed=?,joined_by=? WHERE id=? AND EXISTS
        (SELECT 1 FROM accounts WHERE id=?)`,
      ).bind(now, id, invite.id, id),
      closeApplications(env, id),
    ])
    if (!created.meta.changes) expired()
  } else {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 28 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) invalid()
    const [, created] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE applications SET status='denied' WHERE expires<=? AND status='pending'`,
      ).bind(now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO applications (id,invite_id,email,guest_name,submitted,expires,status,proof,subject)
        SELECT ?,i.id,?,?,?,?,'pending',?,? FROM invitations i
        WHERE i.id=? AND i.member_id='' AND ${live}
          AND NOT EXISTS (SELECT 1 FROM accounts WHERE active=1 AND (subject=? OR email=?))
          AND NOT EXISTS (SELECT 1 FROM applications WHERE (subject=? OR email=?) AND status='pending')
          AND (SELECT COUNT(*) FROM applications WHERE invite_id=i.id AND status='pending')<60
          AND (SELECT COUNT(*) FROM applications WHERE subject=? AND submitted>?)<5`,
      ).bind(
        id,
        who.email,
        name,
        now,
        now + 24 * hour,
        crypto.randomUUID(),
        who.subject,
        invite.id,
        now,
        who.subject,
        who.email,
        who.subject,
        who.email,
        who.subject,
        now - hour,
      ),
    ])
    if (!created.meta.changes) {
      const previous = await session(env, who)
      if (previous.waiting || previous.account) return previous
      fail(409, '申请暂时无法提交，请联系管理员或稍后重试。', 'limit')
    }
  }
  return session(env, who)
}

export async function decide(env: Env, actor: LoginInfo, path: string, body: Body) {
  requireOwner(actor)
  const id = member(body.id)
  const now = Date.now()
  switch (path) {
    case '/approve': {
      const memberId = member(body.memberId)
      const guest = await env.DB.prepare(
        `SELECT p.email,p.subject FROM applications p JOIN invitations i
        ON i.id=p.invite_id WHERE p.id=? AND ${pending}`,
      )
        .bind(id, now)
        .first<Identity>()
      if (!guest?.subject) expired()
      const newId = crypto.randomUUID()
      const [created] = await env.DB.batch([
        newAccount(
          env,
          newId,
          guest,
          memberId,
          now,
          `SELECT 1 FROM applications p JOIN invitations i ON i.id=p.invite_id
            WHERE p.id=? AND p.subject=? AND p.email=? AND i.member_id='' AND ${pending}`,
          [id, guest.subject, guest.email, now],
        ),
        env.DB.prepare(
          `UPDATE applications SET status='approved',account_id=?,claimed=? WHERE id=?
          AND EXISTS(SELECT 1 FROM accounts WHERE id=?)`,
        ).bind(newId, now, id, newId),
        closeInvites(env, newId, now),
        closeApplications(env, newId),
      ])
      if (!created.meta.changes) fail(409, '申请状态或成员绑定已变更，请刷新后重新选择。', 'bound')
      break
    }
    case '/deny': {
      const result = await env.DB.prepare(
        `UPDATE applications SET status='denied' WHERE id=? AND status='pending'`,
      )
        .bind(id)
        .run()
      if (!result.meta.changes) expired()
      break
    }
    case '/remove': {
      const result = await env.DB.prepare(
        `UPDATE accounts SET active=0,removed=?
        WHERE id=? AND role='member' AND active=1`,
      )
        .bind(now, id)
        .run()
      if (!result.meta.changes) fail(409, '无法移除此账号。', 'bound')
      break
    }
    case '/revoke': {
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE invitations SET revoked=? WHERE id=? AND consumed IS NULL AND revoked IS NULL`,
        ).bind(now, id),
        env.DB.prepare(
          `UPDATE applications SET status='denied' WHERE invite_id=? AND status='pending'`,
        ).bind(id),
      ])
      break
    }
    default:
      fail(404, '找不到此操作。')
  }
  return { ok: true }
}
export async function withdraw(env: Env, who: Identity, body: Body) {
  const id = member(body.id)
  await env.DB.prepare(
    `UPDATE applications SET status='denied' WHERE id=? AND subject=? AND status='pending'`,
  )
    .bind(id, who.subject)
    .run()
  return session(env, who)
}
