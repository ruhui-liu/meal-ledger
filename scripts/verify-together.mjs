// Check the actual client package. Private development fixtures are optional:
// a clean checkout with only the public exchange-rate table must also build.
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { gzipSync } from 'node:zlib'

const root = 'dist-team/client'
const read = (path) => readFile(join(root, path))
const resolve = createRequire(import.meta.url).resolve
const directories = ['assets', 'icons', 'ocr', 'data']
const files = []
for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
  const path = relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')
  if (entry.isDirectory()) assert(directories.includes(path), 'Unexpected client directory')
  else {
    assert(entry.isFile(), 'Links and special files are not public assets')
    files.push(path)
  }
}
const inDir = (name) => files.filter((path) => path.startsWith(name + '/')).sort()
assert.deepEqual(inDir('data'), ['data/rates.json'])
assert.deepEqual(files.filter((path) => !path.includes('/')).sort(), [
  'Inter-OFL.txt',
  'index.html',
  'licenses.txt',
  'manifest.webmanifest',
  'sw.js',
])
assert.deepEqual(inDir('icons'), [
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon.svg',
  'icons/mark.svg',
  'icons/maskable-512.png',
])
const models = {
  'ocr/detection.ort.gz': 'pdfmarkdown-ppocrv5-models/detection/PP-OCRv5_mobile_det_infer.ort',
  'ocr/recognition.onnx.gz': 'pdfmarkdown-ppocrv5-models/recognition/PP-OCRv5_mobile_rec_infer.onnx',
  'ocr/ort.wasm.gz': 'onnxruntime-web/ort-wasm-simd-threaded.wasm',
}
assert.deepEqual(
  inDir('ocr'),
  [
    ...Object.keys(models),
    'ocr/LICENSE.txt',
    'ocr/NOTICE.txt',
    'ocr/dictionary.txt',
    'ocr/ort.mjs',
  ].sort(),
)
const html = (await read('index.html')).toString()
assert.match(html, /<html lang="zh-CN">/)
assert.match(html, /<title>饭团记 · 一起记<\/title>/)
assert.match(html, /<meta name="robots" content="[^"]*noindex/)
assert.match(html, /<link rel="manifest"[^>]*crossorigin="use-credentials"/)
assert.match(html, /content="no-referrer"/)
const manifest = JSON.parse(await read('manifest.webmanifest'))
assert.equal(manifest.name, '饭团记 · 一起记')
assert.equal(manifest.short_name, manifest.name)
assert.equal(manifest.id, './?app=together')
assert.equal(manifest.lang, 'zh-CN')
assert.equal(manifest.start_url, './')
for (const icon of manifest.icons) assert(files.includes(icon.src))

// Scan decoded text without including any names or amounts in error output.
const ledger = await readFile('data/ledger.json', 'utf8').then(JSON.parse, (err) => {
  if (err.code !== 'ENOENT') throw err
})
const markers = new Set()
function marker(text, minimum = 8) {
  if (typeof text === 'string' && text.length >= minimum) markers.add(text.slice(0, 96))
}
function photo(ref) {
  if (ref?.startsWith('data:')) marker(ref.slice(96))
  else marker(ref)
}
if (ledger) {
  for (const member of ledger.members) {
    marker(member.name, 2)
    marker(member.id)
    photo(member.avatar)
    for (const value of Object.values(member.qr ?? {})) photo(value)
  }
  for (const item of [...ledger.bills, ...(ledger.payments ?? [])]) {
    marker(item.id)
    marker(item.title, 4)
    marker(item.note, 4)
    for (const ref of item.photos ?? []) photo(ref)
  }
}
function scan(raw) {
  const text = raw.replace(/\\u([a-f0-9]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  assert(
    !/ruhui(?:-|%2d)liu|github\.io\/meal-ledger|github\.com\/[\w-]+\/meal-ledger/i.test(text),
    'Found a private deployment or repository link',
  )
  assert(
    !/media\/(qr|receipts)\/[\w-]+\.(?:jpe?g|png|webp)|data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/]{128}/i.test(
      text,
    ),
    'Found an embedded payment code or receipt',
  )
  assert(!/"(?:bills|payments|members)"\s*:\s*\[\s*\{/.test(text), 'Found a ledger document')
  for (const value of markers) assert(!text.includes(value), 'Found private ledger content')
}
const worker = (await read('sw.js')).toString()
for (const file of files) {
  const bytes = await read(file)
  scan(file)
  if (file.startsWith('assets/')) {
    assert(/^assets\/[\w.-]+-[\w-]{8}\.(js|css|mjs|woff2|webp)$/.test(file), 'Unexpected client bundle')
    if (file.endsWith('.webp')) {
      const name = file.match(/^assets\/(menu|supper)-/)?.[1]
      assert(name && bytes.equals(await readFile('src/assets/' + name + '.webp')), 'Unexpected picture')
    }
    if (file.endsWith('.woff2')) {
      const font = resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
      assert(bytes.equals(await readFile(font)), 'Unexpected font')
    }
  }
  if (file.startsWith('icons/') || file === 'Inter-OFL.txt')
    assert(bytes.equals(await readFile(join('public', file))), 'Unexpected branding')
  if (file === 'data/rates.json')
    assert(bytes.equals(await readFile(file)), 'Unexpected exchange-rate table')
  if (file in models)
    assert(bytes.equals(gzipSync(await readFile(resolve(models[file])))), 'Unexpected OCR binary')
  if (/\.(m?js|css|json|webmanifest|html|svg|txt)$/.test(file)) scan(bytes.toString())
  if (/^(?:assets|icons|ocr)\//.test(file) && !/(?:NOTICE|LICENSE)\.txt$/.test(file)) {
    const hash = createHash('sha256').update(bytes).digest('hex')
    assert(worker.includes(JSON.stringify(file) + ':"' + hash + '"'), 'Service worker asset mismatch')
  }
}

// Exercise the generated worker itself. A redirect with the right bytes and
// a 200 response with sign-in content must both be ineligible for the cache.
const scope = 'https://team.invalid/'
const handlers = {}
const hits = []
const saved = new Map()
const good = 'icons/icon.svg'
const redirect = 'icons/mark.svg'
runInNewContext(
  worker,
  {
    self: {
      registration: { scope },
      addEventListener: (type, fn) => {
        handlers[type] = fn
      },
    },
    URL,
    Response,
    Request,
    crypto: webcrypto,
    caches: { open: async () => ({ put: (url, response) => saved.set(url, response) }) },
    fetch: async (url, options) => {
      const path = new URL(url).pathname.slice(1)
      hits.push(path)
      assert.equal(options.redirect, 'error')
      const body = [good, redirect].includes(path) ? await read(path) : 'sign-in prompt'
      const response = new Response(body, { headers: { 'X-Private': 'account' } })
      return Object.defineProperties(response, {
        type: { value: 'basic' },
        redirected: { value: path === redirect },
      })
    },
  },
  { timeout: 3000 },
)
let installed
handlers.install({
  waitUntil: (promise) => {
    installed = promise
  },
})
await installed
assert.deepEqual(hits.sort(), [...inDir('assets'), ...inDir('icons')].sort())
assert.deepEqual([...saved.keys()], [scope + good])
assert(!saved.get(scope + good).headers.has('X-Private'))
const script = inDir('assets').find((file) => file.endsWith('.js'))
assert(script)
for (const path of [
  '',
  'index.html',
  '?code=test&state=test',
  'signin-with-chatgpt?return_to=%2F',
  'signout-with-chatgpt?return_to=%2F',
  'api/session',
  'login',
  'auth/callback',
  'api/rev',
  'api/ledger',
  'api/auth/login',
  'api/auth/callback?code=test',
  'api/media/qr/check.jpg',
  'data/media/qr/check.jpg',
  script + '?state=return',
]) {
  for (const mode of ['navigate', 'same-origin']) {
    handlers.fetch({
      request: { url: scope + path, method: 'GET', mode, headers: new Headers() },
      respondWith: () => assert.fail('Service worker intercepted a private or dynamic request'),
    })
  }
}
for (const header of ['Authorization', 'X-Onigiri', 'Range']) {
  handlers.fetch({
    request: {
      url: scope + script,
      method: 'GET',
      mode: 'same-origin',
      headers: new Headers({ [header]: 'test' }),
    },
    respondWith: () => assert.fail('Service worker intercepted a credentialed or partial asset request'),
  })
}
console.log('Shared client verified. Only public assets and exchange rates are included.')
