import { preview } from 'vite'

// Serve the same build at the origin root and at a Pages-style project path.
await preview({
  configFile: false,
  appType: 'mpa',
  build: { outDir: process.env.TEST_DIST || 'dist' },
  plugins: [
    {
      name: 'pages-subpath',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          // Serving install pages over HTTP exercises the real worker lifecycle.
          // Request interception makes some engines bypass the controlling worker.
          if (req.url === '/install.html' || req.url === '/upgrade-fixture.html') {
            res.writeHead(200, { 'Content-Type': 'text/html' })
            res.end('<!doctype html><title>Previous installation</title>')
            return
          }
          if (req.url === '/installed-fixture.js') {
            res.writeHead(200, { 'Content-Type': 'application/javascript' })
            res.end('self.onactivate = (e) => e.waitUntil(self.clients.claim())')
            return
          }
          if (req.url?.startsWith('/meal-ledger/')) req.url = req.url.slice('/meal-ledger'.length)
          next()
        })
      },
    },
  ],
  preview: { host: '127.0.0.1', port: Number(process.env.TEST_PORT) || 4175, strictPort: true },
})
