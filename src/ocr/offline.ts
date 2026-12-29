export type ModelStatus = { total: number; loaded: number; done?: boolean; error?: boolean }
export type ModelAction = 'status' | 'download' | 'remove'

// Use the controlling worker's scope and model version. A sibling Pages
// project may cache identically named files with a different OCR version.
export function requestModels(
  action: ModelAction,
  signal?: AbortSignal,
  progress?: (snapshot: ModelStatus) => void,
): Promise<ModelStatus | undefined> {
  const worker = navigator.serviceWorker?.controller
  if (!worker || signal?.aborted || typeof MessageChannel === 'undefined')
    return Promise.resolve(undefined)

  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const finish = (status?: ModelStatus) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      port1.close()
      resolve(status)
    }
    const cancel = () => {
      port1.postMessage('cancel')
      finish()
    }
    // A previous version or an unresponsive worker must not block the sheet.
    const timer = window.setTimeout(cancel, action === 'status' ? 4500 : 185000)
    signal?.addEventListener('abort', cancel, { once: true })
    port1.onmessage = ({ data }: MessageEvent<ModelStatus>) => {
      if (data.done) finish(data)
      else progress?.(data)
    }
    port1.onmessageerror = cancel
    try {
      worker.postMessage({ models: action }, [port2])
    } catch {
      port2.close()
      finish()
    }
  })
}
