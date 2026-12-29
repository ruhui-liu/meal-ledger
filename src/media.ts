import { analyzeReceipt, type ReceiptResult } from './ocr/parser'
import { requestModels } from './ocr/offline'
import type { Progress } from './ocr/engine'
import type { Line } from './ocr/geometry'
import type { Reply } from './ocr/worker'
export type { ReceiptResult }
export { parseReceipt, type Receipt } from './ocr/parser'

export interface ResizeOptions {
  max?: number
  square?: boolean
  quality?: number
}

function message(zh: string, en: string) {
  try {
    return localStorage.getItem('fz.lang') === 'en' ? en : zh
  } catch {
    return zh
  }
}

/** Decode using browser orientation handling and release the Blob URL on both success and error. */
async function readImage(source: Blob) {
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) throw new Error()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Re-encoding strips metadata and composites transparent pixels onto white. */
export async function resizeImage(
  file: File,
  { max = 1600, square = false, quality = 0.85 }: ResizeOptions = {},
): Promise<string> {
  if (file.size > 32 * 1024 * 1024) {
    throw new Error(message('请使用不超过 32 MB 的照片', 'Choose a photo up to 32 MB.'))
  }
  if (file.type && !/^image\/(jpeg|jpg|png|webp|heic|heif|avif|bmp|gif)$/i.test(file.type)) {
    throw new Error(
      message('请使用手机照片、JPEG、PNG 或 WebP 图片', 'Choose a photo, JPEG, PNG or WebP image.'),
    )
  }
  try {
    const image = await readImage(file)
    const { naturalWidth: w, naturalHeight: h } = image
    const sw = square ? Math.min(w, h) : w
    const sh = square ? sw : h
    const scale = Math.min(1, Math.min(max, 4096) / Math.max(sw, sh))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(sw * scale))
    canvas.height = Math.max(1, Math.round(sh * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', quality)
    if (!data.startsWith('data:image/jpeg;base64,')) throw new Error()
    return data
  } catch {
    throw new Error(
      message('照片读取失败，请改用 JPEG 或 PNG 图片', 'Unable to read the photo. Try JPEG or PNG.'),
    )
  }
}

function cancelled() {
  return new DOMException(message('已取消识别', 'Scan cancelled.'), 'AbortError')
}

/** Only the input receipt and our own model files are read. Pixels never leave the browser. */
async function pixels(source: string, signal?: AbortSignal) {
  const url = new URL(source, document.baseURI)
  const local = url.origin === location.origin && ['http:', 'https:', 'blob:'].includes(url.protocol)
  const data = /^data:image\/(?:jpeg|png|webp);base64,/i.test(source)
  const github =
    url.origin === 'https://raw.githubusercontent.com' && url.pathname.includes('/media/receipts/')
  if (!local && !data && !github) throw new Error()
  const res = await fetch(url, { signal, credentials: 'same-origin', referrerPolicy: 'no-referrer' })
  if (!res.ok) throw new Error()
  const image = await readImage(await res.blob())
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
  canvas.width = Math.round(image.naturalWidth * scale)
  canvas.height = Math.round(image.naturalHeight * scale)
  if (Math.min(canvas.width, canvas.height) < 8) throw new Error()
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

async function scan(source: string, progress?: Progress, signal?: AbortSignal): Promise<Line[]> {
  if (signal?.aborted) throw cancelled()
  progress?.(0, 'loading')
  let image: ImageData
  try {
    image = await pixels(source, signal)
  } catch {
    if (signal?.aborted) throw cancelled()
    throw new Error(
      message('无法读取小票，请换一张清晰的照片', 'Unable to read this receipt. Try a clear photo.'),
    )
  }
  if (signal?.aborted) throw cancelled()
  let worker: Worker | undefined
  let timeout: number | undefined
  let cancel: (() => void) | undefined
  try {
    if (navigator.onLine === false && navigator.serviceWorker?.controller) {
      const status = await requestModels('status', signal)
      if (signal?.aborted) throw cancelled()
      if (status && !status.error && status.loaded < status.total) throw new Error()
    }
    const task = new Worker(new URL('./ocr/worker.ts', import.meta.url), { type: 'module' })
    worker = task
    return await new Promise<Line[]>((resolve, reject) => {
      cancel = () => reject(cancelled())
      signal?.addEventListener('abort', cancel, { once: true })
      const resetTimeout = () => {
        clearTimeout(timeout)
        timeout = window.setTimeout(() => reject(), 180000)
      }
      resetTimeout()
      task.onerror = task.onmessageerror = () => reject()
      task.onmessage = (event: MessageEvent<Reply>) => {
        const msg = event.data
        if (msg.type === 'progress') {
          resetTimeout()
          progress?.(msg.fraction, msg.status)
        }
        if (msg.type === 'result') {
          progress?.(1, 'done')
          resolve(msg.lines)
        }
        if (msg.type === 'failure') reject()
      }
      const base = new URL('./ocr/', document.baseURI).href
      task.postMessage({ image, base }, [image.data.buffer])
    })
  } catch {
    if (signal?.aborted) throw cancelled()
    throw new Error(
      message(
        '小票识别失败。首次使用需要联网下载模型，也可以手动录入。',
        'Unable to scan. Connect to download the model on first use, or enter the details manually.',
      ),
    )
  } finally {
    clearTimeout(timeout)
    if (cancel) signal?.removeEventListener('abort', cancel)
    worker?.terminate()
  }
}

export async function recognizeReceipt(
  image: string,
  today: string,
  onProgress?: Progress,
  signal?: AbortSignal,
): Promise<ReceiptResult> {
  return analyzeReceipt(await scan(image, onProgress, signal), today)
}

export async function ocr(image: string, onProgress?: Progress, signal?: AbortSignal): Promise<string> {
  return (await scan(image, onProgress, signal)).map((line) => line.text).join('\n')
}
