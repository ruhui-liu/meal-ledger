import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

const root = process.argv[2] || 'dist'
const manifest = JSON.parse(await readFile(join(root, 'manifest.webmanifest'), 'utf8'))
const shared = manifest.id === './?app=together'
async function files(folder) {
  const list = await readdir(folder, { withFileTypes: true })
  return (
    await Promise.all(
      list.map((entry) => {
        const path = join(folder, entry.name)
        return entry.isDirectory() ? files(path) : relative(root, path).split(sep).join('/')
      }),
    )
  )
    .flat()
    .sort()
}
async function version(list) {
  const hash = createHash('sha256')
  for (const name of list) hash.update(name).update(await readFile(join(root, name)))
  return hash.digest('hex').slice(0, 16)
}
const shell = [
  ...(shared ? [] : ['index.html', 'manifest.webmanifest']),
  ...(await files(join(root, 'assets'))),
  ...(await files(join(root, 'icons'))).filter((x) => !x.endsWith('.jpg')),
]
const ocr = (await files(join(root, 'ocr'))).filter((x) => !/(?:NOTICE|LICENSE)\.txt$/.test(x))
const sizes = Object.fromEntries(
  await Promise.all(ocr.map(async (file) => [file, (await stat(join(root, file))).size])),
)
// Seed the files referenced by small, self-contained personal snapshots.
// Larger libraries stay on demand so installation time is bounded. Pages
// builds have an empty ledger and never include private media paths.
async function personalMedia() {
  const ledger = JSON.parse(await readFile(join(root, 'data/ledger.json'), 'utf8'))
  const refs = new Set([
    ...ledger.members.flatMap((m) => Object.values(m.qr || {})),
    ...ledger.bills.flatMap((b) => b.photos || []),
  ])
  const photos = [...refs]
    .filter(
      (p) => typeof p === 'string' && /^media\/(?:qr|receipts)\/[\w-]+\.(?:jpe?g|png|webp)$/.test(p),
    )
    .map((p) => 'data/' + p)
  const mediaSize =
    photos.length <= 32
      ? (
          await Promise.all(
            photos.map((p) =>
              stat(join(root, p)).then(
                (s) => s.size,
                () => Infinity,
              ),
            ),
          )
        ).reduce((a, b) => a + b, 0)
      : Infinity
  return mediaSize <= 4 * 1024 * 1024 ? photos : []
}
// Static bytes are the only cacheable material in the shared app. A host
// might serve a sign-in page even at a script URL, including with HTTP 200.
const hashes = shared ? {} : null
if (hashes) {
  for (const file of [...shell, ...ocr]) {
    hashes[file] = createHash('sha256')
      .update(await readFile(join(root, file)))
      .digest('hex')
  }
}
const settings = {
  // Some static hosts redirect index.html to the scope root. Browsers can
  // reject a cached redirected response when the worker handles navigation.
  shell: shell.map((file) => (file === 'index.html' ? '' : file)),
  media: shared ? [] : await personalMedia(),
  hashes,
  ocr,
  sizes,
  appVersion: await version(shell),
  modelVersion: await version(ocr),
}
await writeFile(join(root, 'sw.js'), '(' + start.toString() + ')(' + JSON.stringify(settings) + ')\n')
console.log('Offline shell:', shell.length, 'files. Recognition assets are requested on first scan.')

// Keep code and model caches independent, so a design update does not force
// everyone to download the models again. Each Pages deployment has its own scope.
function start({ shell, media, hashes, ocr, sizes, appVersion, modelVersion }) {
  const root = new URL(self.registration.scope)
  const shared = !!hashes
  const prefix = 'onigiri:' + root.pathname + (shared ? ':together:' : ':')
  const appName = prefix + 'shell:' + appVersion
  const modelName = prefix + 'models:' + modelVersion
  const dataName = prefix + 'public-media'
  const absolute = (path) => new URL(path, root).href
  const assets = new Set(shell)
  const models = new Set(ocr)
  const valid = (response) => response.ok && !response.redirected && response.type === 'basic'

  async function save(cache, key, response) {
    if (!shared) return cache.put(key, response)
    const path = new URL(key).pathname.slice(root.pathname.length)
    if (!valid(response) || !hashes[path]) throw new Error('Not a shared app asset')
    const bytes = await response.arrayBuffer()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const actual = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('')
    if (actual !== hashes[path]) throw new Error('Unexpected asset contents')
    // Strip response headers which might be specific to the signed-in user.
    const type = response.headers.get('content-type') || 'application/octet-stream'
    return cache.put(key, new Response(bytes, { headers: { 'content-type': type } }))
  }

  self.addEventListener('install', (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(appName)
        if (shared) {
          await Promise.allSettled(
            shell.map(async (path) => {
              const key = absolute(path)
              const response = await fetch(key, {
                mode: 'same-origin',
                cache: 'reload',
                redirect: 'error',
              })
              await save(cache, key, response)
            }),
          )
          return
        }
        await cache.addAll(shell.map((path) => new Request(absolute(path), { cache: 'reload' })))
        if (!media.length) return
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15000)
        try {
          const photos = await caches.open(dataName)
          await Promise.allSettled(
            media.map(async (path) => {
              const url = absolute(path)
              if (await photos.match(url)) return
              const response = await fetch(url, { mode: 'same-origin', signal: controller.signal })
              if (valid(response) && response.headers.get('content-type')?.startsWith('image/'))
                await photos.put(url, response)
            }),
          )
        } catch {
          // Offline images are optional. A quota error must not block the app.
        } finally {
          clearTimeout(timer)
        }
      })(),
    )
  })
  // The app may explicitly prepare scans for a trip without asking the user
  // to upload a dummy photo. No user-provided URLs are accepted here.
  async function manageModels(action, port) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 180000)
    const total = ocr.reduce((sum, path) => sum + sizes[path], 0)
    let loaded = 0
    port.onmessage = (e) => {
      if (e.data === 'cancel') controller.abort()
    }
    try {
      if (action === 'remove') await caches.delete(modelName)
      else if (action === 'download' || (await caches.has(modelName))) {
        const cache = await caches.open(modelName)
        for (const path of ocr) {
          const url = absolute(path)
          if (await cache.match(url)) loaded += sizes[path]
          else if (action === 'download') {
            const response = await fetch(url, {
              mode: 'same-origin',
              cache: 'no-store',
              ...(shared ? { redirect: 'error' } : {}),
              signal: controller.signal,
            })
            if (!valid(response) || response.headers.get('content-type')?.includes('text/html'))
              throw new Error()
            const reader = response.clone().body?.getReader()
            const before = loaded
            const track = async () => {
              if (!reader) return
              for (;;) {
                const chunk = await reader.read()
                if (chunk.done) break
                loaded = Math.min(before + sizes[path], loaded + chunk.value.byteLength)
                port.postMessage({ loaded, total })
              }
            }
            await Promise.all([save(cache, url, response), track()])
            loaded = before + sizes[path]
          }
        }
      }
      port.postMessage({ done: true, loaded, total })
    } catch {
      port.postMessage({ done: true, error: true, loaded, total })
    } finally {
      clearTimeout(timer)
      port.close()
    }
  }
  self.addEventListener('message', (event) => {
    if (event.data === 'activate') event.waitUntil(self.skipWaiting())
    if (
      ['download', 'remove', 'status'].includes(event.data?.models) &&
      event.ports?.[0] &&
      event.source?.url.startsWith(root.href)
    ) {
      event.waitUntil(manageModels(event.data.models, event.ports[0]))
    }
  })
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys()
        for (const key of keys) {
          if (key.startsWith(prefix) && ![appName, modelName, dataName].includes(key))
            await caches.delete(key)
        }
        if (!shared && keys.includes('meal-ledger-v1')) {
          const old = await caches.open('meal-ledger-v1')
          for (const req of await old.keys()) {
            if (!req.url.startsWith(root.href)) continue
            // v1 used one cache for the entire origin, including offline data.
            // Retire only known program files, never photos, ledgers or siblings.
            const path = new URL(req.url).pathname.slice(root.pathname.length)
            if (
              /^(?:|index\.html|manifest\.webmanifest|css\/(?:style|themes)\.css|js\/(?:app|calc|i18n|receipt|store|util)\.js|icons\/(?:icon\.svg|icon-(?:180|192|512)\.png|og\.jpg))$/.test(
                path,
              )
            )
              await old.delete(req)
          }
        }
        await self.clients.claim()
      })(),
    )
  })

  async function fromCache(event, name, key, networkFirst = false) {
    const request = event.request
    const cache = await caches.open(name).catch(() => null)
    // Keep a single removable copy of the OCR files in CacheStorage.
    const network = () =>
      fetch(
        request,
        shared
          ? { cache: 'no-store', redirect: 'error' }
          : name === modelName
            ? { cache: 'no-store' }
            : undefined,
      )
    if (!cache) return network()
    if (!networkFirst) {
      const hit = await cache.match(key)
      if (hit) return hit
    }
    try {
      const response = await network()
      if (valid(response) && !response.headers.get('content-type')?.includes('text/html')) {
        // Cache failures (private mode, quota) must not break a successful request.
        event.waitUntil(save(cache, key, response.clone()).catch(() => {}))
      }
      return response
    } catch (err) {
      const hit = await cache.match(key)
      if (hit) return hit
      // An offline photo may exist only in v1. Read the exact same-origin
      // file on network failure, without treating stale ledger data as fresh.
      if (name === dataName && (await caches.has('meal-ledger-v1'))) {
        const old = await (await caches.open('meal-ledger-v1')).match(key)
        if (old && valid(old) && old.headers.get('content-type')?.startsWith('image/')) return old
      }
      throw err
    }
  }
  self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range'))
      return
    const url = new URL(request.url)
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return
    const path = url.pathname.slice(root.pathname.length)
    // Login, callback, invitation and API requests must always go straight
    // to the origin. Even the root document may be an authentication return.
    if (
      shared &&
      (request.mode === 'navigate' ||
        url.search ||
        request.headers.has('X-Onigiri') ||
        !(assets.has(path) || models.has(path)))
    )
      return
    if (request.mode === 'navigate' && (path === '' || path === 'index.html')) {
      event.respondWith(fromCache(event, appName, root.href))
    } else if (assets.has(path)) event.respondWith(fromCache(event, appName, absolute(path)))
    else if (models.has(path)) event.respondWith(fromCache(event, modelName, absolute(path)))
    else if (/^data\/media\/(?:qr|receipts)\/[\w-]+\.(?:jpe?g|webp|png)$/.test(path) && !url.search) {
      event.respondWith(fromCache(event, dataName, absolute(path), true))
    }
  })
}
