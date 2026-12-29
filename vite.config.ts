import { defineConfig } from 'vitest/config'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { receiptAssets } from './src/ocr/vite.ts'

// The private build has a local snapshot. The Pages CDN never needs the owner's
// ledger, avatars, receipts or QR codes. GitHub mode reads them from the API.
let publicBuild = false
export default defineConfig({
  base: './',
  build: { license: { fileName: 'licenses.txt' } },
  plugins: [
    react(),
    receiptAssets(),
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
            "img-src 'self' data: blob: https://raw.githubusercontent.com",
            "connect-src 'self' data: blob: https://api.github.com https://raw.githubusercontent.com",
            "manifest-src 'self'",
            "base-uri 'none'",
            "form-action 'none'",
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
      configResolved(config) {
        publicBuild = config.mode === 'pages'
      },
      async writeBundle({ dir }) {
        const root = fileURLToPath(new URL('./data/', import.meta.url))
        const out = join(dir || 'dist', 'data')
        if (!publicBuild) return cp(root, out, { recursive: true })
        await mkdir(out, { recursive: true })
        await cp(join(root, 'rates.json'), join(out, 'rates.json'))
        await writeFile(
          join(out, 'ledger.json'),
          JSON.stringify({ version: 1, members: [], bills: [], payments: [] }),
        )
      },
    },
  ],
  test: { include: ['tests/**/*.test.ts'] },
})
