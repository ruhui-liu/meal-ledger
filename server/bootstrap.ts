// Deliberately a separate entry point. Build only for an empty owner-private
// site, then remove SETUP_KEY and publish server/index.ts for normal use.
import { fail, type Env } from './common'
import { emailAddress, issue } from './access'
import { getSnapshot, headRev, seedLedger } from './ledger'
import { errorResponse, readBody } from './index'
import { mediaRefs, sha256 } from './files'
import { isSafeId, isSafeImage, parseLedger } from '../src/validation'
import type { LoginInfo } from '../src/together/contract'

async function provision(env: Env, body: Record<string, unknown>) {
  const email = emailAddress(body.email)
  const data = parseLedger(body.ledger)
  const owner = data.members.find((m) => m.id === body.owner && !m.inactive)
  if (!owner || !isSafeId(owner.id)) fail(400, '请指定有效管理员。')
  if ((await headRev(env)) > 1) fail(409, '账本已在使用。')
  const list = mediaRefs(data)
  const media = body.media as Record<string, { bytes: string; hash: string }>
  if (!media || typeof media !== 'object' || list.length > 24) fail(400, '附件列表无效。')
  const existing = await env.DB.prepare(
    `SELECT id,member_id AS memberId,role,email,name,subject FROM accounts WHERE role='owner'`,
  ).first<LoginInfo & { subject: string | null }>()
  if (existing && (existing.subject || existing.email !== email || existing.memberId !== owner.id))
    fail(409, '管理员已经完成绑定。')
  const verified: Record<string, string> = {}
  for (const ref of list) {
    if (!isSafeImage(ref) || !ref.startsWith('media/') || !media[ref]?.bytes) fail(400, '缺少原始附件。')
    const file = media[ref]
    const bytes = Uint8Array.from(atob(file.bytes), (v) => v.charCodeAt(0))
    if (bytes.byteLength > 4 * 1024 * 1024 || (await sha256(bytes)) !== file.hash)
      fail(400, '原附件校验失败。')
    if (!(await env.BUCKET.head(ref))) {
      await env.BUCKET.put(ref, bytes, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: {
          contentType: ref.endsWith('.png')
            ? 'image/png'
            : ref.endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg',
        },
      })
    }
    const remote = await env.BUCKET.get(ref)
    if (!remote) fail(500, '未找到已写入的附件。')
    const hash = await sha256(
      new Uint8Array(
        await new Response(remote.body as unknown as ReadableStream<Uint8Array>).arrayBuffer(),
      ),
    )
    if (hash !== file.hash) fail(409, '附件内容存在冲突。')
    verified[ref] = hash
  }
  await seedLedger(env, data)
  const actor: LoginInfo = existing ?? {
    id: crypto.randomUUID(),
    memberId: owner.id,
    name: owner.name,
    role: 'owner',
    email,
  }
  if (!existing) {
    await env.DB.prepare(
      `INSERT INTO accounts(id,member_id,name,email,role,joined) VALUES(?,?,?,?,'owner',?)`,
    )
      .bind(actor.id, actor.memberId, actor.name, email, Date.now())
      .run()
  }
  const { rev, data: copy } = await getSnapshot(env, actor)
  if (rev !== 1 || JSON.stringify(copy) !== JSON.stringify(data)) fail(409, '远端账本与导入文件不一致。')
  let expires: number | undefined
  if (typeof body.groupToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.groupToken)) {
    const invite = await issue(env, actor, { memberId: '', hours: 168 }, body.groupToken)
    expires = invite.expires
  }
  return {
    rev,
    verified,
    expires,
    ledgerHash: await sha256(new TextEncoder().encode(JSON.stringify(copy))),
    members: copy.members.length,
    bills: copy.bills.length,
    payments: copy.payments.length,
  }
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      if (
        request.method !== 'POST' ||
        new URL(request.url).pathname !== '/api/setup' ||
        !env.SETUP_KEY ||
        env.SETUP_KEY.length < 48 ||
        request.headers.get('X-Onigiri-Setup') !== env.SETUP_KEY
      )
        fail(404, '服务正在准备中。')
      return Response.json(await provision(env, await readBody(request, true)), {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    } catch (err) {
      return errorResponse(err)
    }
  },
}
