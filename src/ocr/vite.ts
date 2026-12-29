import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const resolve = createRequire(import.meta.url).resolve

/** Keep the same on-demand, same-origin assets in Vite and the static Pages build. */
export function receiptAssets(): Plugin {
  const runtime = dirname(resolve('onnxruntime-web/wasm'))
  const assets = new Map<string, string>([
    [
      'ocr/detection.ort.gz',
      resolve('pdfmarkdown-ppocrv5-models/detection/PP-OCRv5_mobile_det_infer.ort'),
    ],
    [
      'ocr/recognition.onnx.gz',
      resolve('pdfmarkdown-ppocrv5-models/recognition/PP-OCRv5_mobile_rec_infer.onnx'),
    ],
    ['ocr/dictionary.txt', resolve('pdfmarkdown-ppocrv5-models/recognition/ppocrv5_dict.txt')],
    ['ocr/LICENSE.txt', resolve('pdfmarkdown-ppocrv5-models/LICENSE')],
    ['ocr/NOTICE.txt', resolve('./NOTICE.txt')],
    ['ocr/ort.mjs', join(runtime, 'ort.wasm.bundle.min.mjs')],
    ['ocr/ort.wasm.gz', resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')],
  ])

  const read = (name: string, path: string) => {
    const data = readFileSync(path)
    return name.endsWith('.gz') ? gzipSync(data) : data
  }

  return {
    name: 'local-receipt-assets',
    configureServer(server) {
      const cache = new Map<string, Buffer>()
      server.middlewares.use(server.config.base, (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].slice(1)
        const path = assets.get(name)
        if (!path) return next()
        const data = cache.get(name) ?? read(name, path)
        cache.set(name, data)
        const mime = name.endsWith('.txt')
          ? 'text/plain;charset=utf-8'
          : name.endsWith('.mjs')
            ? 'text/javascript'
            : 'application/octet-stream'
        res.setHeader('Content-Type', mime)
        res.setHeader('Content-Length', data.length)
        res.end(data)
      })
    },
    generateBundle() {
      for (const [fileName, path] of assets) {
        this.emitFile({ type: 'asset', fileName, source: read(fileName, path) })
      }
    },
  }
}
