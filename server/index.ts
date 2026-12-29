import { fail, HttpError, type Env } from './common'
import { mediaResponse } from './files'
import { commitEdit, getSnapshot, headRev, listHistory, undoEdit } from './ledger'
import {
  account,
  decide,
  identity,
  issue,
  join,
  manage,
  preview,
  reopenGroup,
  requestsCount,
  session,
  sessionError,
  withdraw,
} from './access'
import type { EditRequest, UndoRequest } from '../src/together/contract'

const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
}
const json = (value: unknown, status = 200) => Response.json(value, { status, headers })

export async function readBody(request: Request, large = false) {
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json')
    fail(415, '请使用 JSON 格式提交。')
  const limit = large ? 16 * 1024 * 1024 : 4096
  const tooLarge = () => fail(413, '上传内容过大，请压缩图片后重试。')
  if (Number(request.headers.get('Content-Length')) > limit) tooLarge()
  const reader = request.body?.getReader()
  if (!reader) fail(400, '请求内容为空。')
  const decoder = new TextDecoder()
  let total = 0,
    raw = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      void reader.cancel().catch(() => undefined)
      tooLarge()
    }
    raw += decoder.decode(value, { stream: true })
  }
  let body: unknown
  try {
    body = JSON.parse(raw + decoder.decode())
  } catch {
    fail(400, '无法读取提交内容。')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, '内容格式不正确。')
  return body as Record<string, unknown>
}

async function api(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice(4)
  const origin = request.headers.get('Origin')
  const site = request.headers.get('Sec-Fetch-Site')
  const post = request.method === 'POST'
  if (request.method !== 'GET' && !post) fail(405, '不支持此操作。')
  if (
    (origin && origin !== url.origin) ||
    (site && site !== 'same-origin') ||
    request.headers.get('X-Onigiri') !== 'together'
  )
    fail(403, '请从饭团记内访问。')
  if (post && !origin) fail(403, '请从饭团记内提交。')
  const who = await identity(request)
  if (post && path === '/session') {
    await readBody(request)
    return json(await session(env, who))
  }
  if (!who) sessionError()
  const actor = await account(env, who)
  if (post && ['/preview', '/join', '/withdraw'].includes(path)) {
    if (actor) fail(409, '当前账号已经加入共享账本。', 'already')
    const body = await readBody(request)
    if (path === '/preview') return json(await preview(env, who, body))
    if (path === '/withdraw') return json(await withdraw(env, who, body))
    return json(await join(env, who, body))
  }
  // Pin all reads and mutations to the account that opened this tab.
  if (!actor || request.headers.get('X-Onigiri-Account') !== actor.id) sessionError()
  if (!post) {
    switch (path) {
      case '/ledger':
        return json(await getSnapshot(env, actor))
      case '/rev':
        return json({
          rev: await headRev(env),
          pending: actor.role === 'owner' ? await requestsCount(env) : undefined,
        })
      case '/history':
        return json(await listHistory(env, actor, Number(url.searchParams.get('limit') ?? 40)))
      case '/manage':
        return json(await manage(env, actor))
    }
    if (path.startsWith('/media/')) return mediaResponse(env, actor, path.slice(1))
  } else {
    const body = await readBody(request, path === '/edits')
    switch (path) {
      case '/edits':
        return json(await commitEdit(env, actor, body as unknown as EditRequest))
      case '/undo':
        return json(await undoEdit(env, actor, body as unknown as UndoRequest))
      case '/group-code':
        return json(await reopenGroup(env, actor, body))
      case '/invites':
        return json(await issue(env, actor, body))
      case '/approve':
      case '/deny':
      case '/remove':
      case '/revoke':
        return json(await decide(env, actor, path, body))
    }
  }
  fail(404, '找不到此操作。')
}

export function errorResponse(err: unknown) {
  if (err instanceof HttpError) return json({ code: err.code, message: err.message }, err.status)
  // Do not echo database messages, identity headers or submitted content.
  return json({ code: 'server', message: '服务暂时不可用，请稍后重试。' }, 500)
}

export default {
  async fetch(request: Request, env: Env) {
    try {
      const url = new URL(request.url)
      if (url.pathname === '/api' || url.pathname.startsWith('/api/'))
        return await api(request, env, url)
      if (
        (url.pathname.startsWith('/data/') && url.pathname !== '/data/rates.json') ||
        url.pathname.startsWith('/media/') ||
        !env.ASSETS
      )
        fail(404, '没有找到此文件。')
      return await env.ASSETS.fetch(request)
    } catch (err) {
      return errorResponse(err)
    }
  },
}
