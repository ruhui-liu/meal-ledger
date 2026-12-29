import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../server/index'
import { seedLedger } from '../server/ledger'
import { bill, harness, ledger, owner } from '../tests/together-ledger-harness'

const root = fileURLToPath(new URL('../dist-team/client', import.meta.url))
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

async function asset(request: Request) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
  try {
    const pathname = decodeURIComponent(new URL(request.url).pathname)
    const file = resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''))
    if (!file.startsWith(root + sep)) return new Response(null, { status: 404 })
    const bytes = await readFile(file)
    return new Response(request.method === 'HEAD' ? null : bytes, {
      headers: {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
        'Content-Length': String(bytes.byteLength),
      },
    })
  } catch {
    return new Response('Asset not found', { status: 404 })
  }
}

// Only browser request metadata used by the app crosses this boundary. In
// particular, client-supplied platform identity headers and cookies do not.
const forwarded = [
  'accept',
  'content-type',
  'content-length',
  'origin',
  'referer',
  'sec-fetch-site',
  'sec-fetch-mode',
  'x-onigiri',
  'x-onigiri-account',
  'user-agent',
]
async function workerRequest(req: IncomingMessage, url: URL, identity?: string) {
  const headers = new Headers()
  for (const key of forwarded) {
    const value = req.headers[key]
    if (typeof value === 'string') headers.set(key, value)
  }
  if (identity) {
    headers.set('oai-authenticated-user-id', 'test-' + identity)
    headers.set('oai-authenticated-user-email', identity + '@example.org')
  }
  const method = req.method ?? 'GET'
  const chunks: Buffer[] = []
  if (method !== 'GET' && method !== 'HEAD') {
    for await (const chunk of req) chunks.push(chunk)
  }
  return new Request(url, { method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined })
}

function cookie(req: IncomingMessage, key: string) {
  const prefix = key + '='
  return req.headers.cookie
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(prefix))
    ?.slice(prefix.length)
}

export async function startSharedSite() {
  const { env, DB, BUCKET } = harness()
  env.ASSETS = { fetch: asset }
  env.GROUP_QR_KEY = randomUUID() + randomUUID()
  const data = ledger()
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())
  data.bills = [
    bill('historical-a', {
      date,
      title: '原账午餐',
      amount: 3600,
      createdBy: 'a',
      createdAt: date + 'T03:00:00Z',
      split: { mode: 'equal', members: ['a', 'b', 'c'] },
    }),
    bill('historical-b', {
      date,
      title: '原账晚餐',
      meal: '晚餐',
      currency: 'CNY',
      amount: 80,
      createdBy: 'a',
      createdAt: date + 'T10:00:00Z',
      split: { mode: 'equal', members: ['a', 'b'] },
    }),
  ]
  await seedLedger(env, data)
  DB.account(owner)
  DB.sql.prepare("UPDATE accounts SET email='owner@example.org', subject=NULL WHERE id=?").run(owner.id)

  const sessions = new Map<string, string>()
  const cookieName = 'test-session-' + randomUUID()
  let origin = ''
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', origin)
      if (url.origin !== origin || req.headers.host !== url.host) {
        res.writeHead(400).end()
        return
      }
      const token = cookie(req, cookieName)
      if (url.pathname === '/signin-with-chatgpt' || url.pathname === '/signout-with-chatgpt') {
        const next = new URL(url.searchParams.get('return_to') || '/', origin)
        if (token) sessions.delete(token)
        let sessionCookie = cookieName + '=; Max-Age=0'
        if (url.pathname === '/signin-with-chatgpt') {
          const user = cookie(req, 'test-user')
          if (!user || !['owner', 'bob', 'cat', 'other'].includes(user)) {
            res.writeHead(401).end('Missing test-user cookie')
            return
          }
          const session = randomUUID()
          sessions.set(session, user)
          sessionCookie = cookieName + '=' + session
        }
        res
          .writeHead(303, {
            Location: next.origin === origin ? next.href : origin + '/',
            'Cache-Control': 'no-store',
            'Set-Cookie': sessionCookie + '; HttpOnly; Path=/; SameSite=Lax',
          })
          .end()
        return
      }

      const request = await workerRequest(req, url, token ? sessions.get(token) : undefined)
      const response = await worker.fetch(request, env)
      res.statusCode = response.status
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') res.setHeader(key, value)
      })
      const cookies = response.headers.getSetCookie()
      if (cookies.length) res.setHeader('Set-Cookie', cookies)
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(error instanceof Error ? error.message : 'Local shared fixture failed')
    }
  })
  await new Promise<void>((ready, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('Missing fixture port'))
      origin = 'http://127.0.0.1:' + address.port
      server.off('error', reject)
      ready()
    })
  })
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= new Promise<void>((done, reject) => {
      server.close((err) => {
        sessions.clear()
        DB.sql.close()
        if (err) reject(err)
        else done()
      })
      server.closeAllConnections()
    }))
  return { origin, close, DB, BUCKET }
}
