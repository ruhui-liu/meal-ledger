import { defineConfig } from 'vitest/config'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { receiptAssets } from './src/ocr/vite.ts'

const root = fileURLToPath(new URL('./', import.meta.url))
const name = '饭团记 · 一起记'
const description = '和受邀成员一起记账，核对分摊、还款和消费统计。'

// Only approved public files enter the shared site. New private branding or
// media placed under public/ must not silently become part of a team build.
async function sharedAssets(dir: string) {
  const source = join(root, 'public')
  const manifest = JSON.parse(await readFile(join(source, 'manifest.webmanifest'), 'utf8'))
  const shared = {
    ...manifest,
    name,
    short_name: name,
    description,
    id: './?app=together',
    lang: 'zh-CN',
  }
  await mkdir(join(dir, 'icons'), { recursive: true })
  await writeFile(join(dir, 'manifest.webmanifest'), JSON.stringify(shared, null, 2) + '\n')
  await cp(join(source, 'Inter-OFL.txt'), join(dir, 'Inter-OFL.txt'))
  for (const icon of [
    'icon.svg',
    'mark.svg',
    'icon-180.png',
    'icon-192.png',
    'icon-512.png',
    'maskable-512.png',
  ]) {
    await cp(join(source, 'icons', icon), join(dir, 'icons', icon))
  }
}

export default defineConfig(({ mode }) => {
  const together = mode === 'together'
  return {
    base: './',
    build: { license: { fileName: 'licenses.txt' }, copyPublicDir: !together },
    plugins: [
      react(),
      receiptAssets(),
      {
        name: 'shared-metadata',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            if (!together) return
            // The personal social card links to a different deployment.
            return html
              .replace(
                /<meta\s+(?:property="og:[^"]+"|name="(?:twitter:[^"]+|apple-mobile-web-app-title|description)")\s+[^>]*>\s*/g,
                '',
              )
              .replace(
                /<title>[^<]*<\/title>/,
                `<title>${name}</title>
    <meta name="apple-mobile-web-app-title" content="${name}" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta name="description" content="${description}" />`,
              )
          },
        },
      },
      {
        name: 'production-content-policy',
        apply: 'build',
        transformIndexHtml: {
          order: 'post',
          handler(html) {
            // Only the theme initialization runs before the module bundle.
            // Bind it to its exact content, without permitting arbitrary inline JS.
            const bootstrap = html.match(/<script>([\s\S]+?)<\/script>/)?.[1]
            if (!bootstrap) throw new Error('Missing theme bootstrap')
            const digest = createHash('sha256').update(bootstrap.replace(/\r\n/g, '\n')).digest('base64')
            const content = [
              "default-src 'none'",
              `script-src 'self' 'sha256-${digest}' 'wasm-unsafe-eval'`,
              "style-src 'self' 'unsafe-inline'",
              "worker-src 'self'",
              "font-src 'self' data:",
              "img-src 'self' data: blob:" + (together ? '' : ' https://raw.githubusercontent.com'),
              "connect-src 'self' data: blob:" +
                (together ? '' : ' https://api.github.com https://raw.githubusercontent.com'),
              "manifest-src 'self'",
              "base-uri 'none'",
              together ? "form-action 'self'" : "form-action 'none'",
            ].join('; ')
            return [
              {
                tag: 'meta',
                injectTo: 'head-prepend',
                attrs: { 'http-equiv': 'Content-Security-Policy', content },
              },
            ]
          },
        },
      },
      {
        name: 'ledger-data',
        async writeBundle({ dir = 'dist' }) {
          const data = join(root, 'data')
          const out = join(dir, 'data')
          if (!together && mode !== 'pages') return cp(data, out, { recursive: true })
          await mkdir(out, { recursive: true })
          await cp(join(data, 'rates.json'), join(out, 'rates.json'))
          if (together) return sharedAssets(dir)
          await writeFile(
            join(out, 'ledger.json'),
            JSON.stringify({ version: 1, members: [], bills: [], payments: [] }),
          )
        },
      },
    ],
    test: { include: ['tests/**/*.test.ts'] },
  }
})
