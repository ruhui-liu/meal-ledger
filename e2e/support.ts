import { expect, test as base, type Page } from '@playwright/test'
import { createServer, get } from 'node:http'
import { once } from 'node:events'

type IsolatedHost = { url: string; disconnected: boolean; privateHost: boolean }
export const test = base.extend<{ errors: string[]; origin: IsolatedHost }>({
  // Playwright's offline mode can leave the service worker itself online.
  // Sever HTTP connections for this test's origin as well, so a network
  // response can never be mistaken for a successful offline cache read.
  origin: async ({ baseURL }, use) => {
    const upstream = new URL(baseURL!)
    const host = { url: '', disconnected: false, privateHost: false }
    const server = createServer((req, res) => {
      if (host.disconnected) {
        res.destroy()
        return
      }
      // Reproduce a signed-in static host that serves only the canonical URL.
      if (host.privateHost) {
        if (!req.headers.cookie?.includes('test-session=active')) {
          res.writeHead(401, { 'Content-Type': 'text/html' })
          res.end('<title>Please sign in</title>')
          return
        }
        if (req.url === '/index.html') {
          res.writeHead(307, { Location: '/' })
          res.end()
          return
        }
      }
      const incoming = get(
        { hostname: upstream.hostname, port: upstream.port, path: req.url },
        (response) => {
          res.writeHead(response.statusCode!, response.headers)
          response.pipe(res)
        },
      )
      incoming.on('error', () => res.destroy())
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Test host not listening')
      host.url = 'http://127.0.0.1:' + address.port + '/'
      await use(host)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  },
  errors: [
    async ({ page }, use) => {
      const errors: string[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('console', (event) => {
        if (event.text().startsWith('CSP violation ')) errors.push(event.text())
      })
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) =>
          console.error('CSP violation ' + event.effectiveDirective),
        )
      })
      await use(errors)
      expect(errors).toEqual([])
    },
    { auto: true },
  ],
})
export { expect }
export const button = (p: Page, name: string | RegExp) =>
  p.getByRole('button', { name, exact: typeof name === 'string' }).last()
export const open = async (p: Page, hash = '', root = './') => {
  await p.clock.setFixedTime(new Date('2026-12-30T11:00:00+09:00'))
  await p.goto(root + hash)
  await expect(p.locator('main h1')).toBeVisible()
}
export async function choose(p: Page, label: string, value: string) {
  await button(p, new RegExp('^' + label + '(?: ·|$)')).click()
  await p.getByRole('menuitem', { name: value, exact: true }).click()
}
export const closeSheet = (p: Page) => button(p, '关闭').click()
export const search = async (p: Page, q: string) => {
  await button(p, '搜索账目').click()
  await p.locator('.search-sheet input').fill(q)
}
export const readyOffline = async (p: Page) => {
  await p.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }),
      )
  })
}
export async function downloadText(p: Page, label: string) {
  const [result] = await Promise.all([p.waitForEvent('download'), button(p, label).click()])
  const stream = await result.createReadStream()
  const blocks: Buffer[] = []
  for await (const part of stream) blocks.push(part)
  return Buffer.concat(blocks).toString('utf-8')
}
export async function backups(p: Page) {
  await button(p, '设置').click()
  await button(p, /备份与导入/).click()
  await expect(button(p, '下载完整备份')).toBeVisible()
}
