import { useEffect, useState } from 'react'

export function useUpdate() {
  const [worker, setWorker] = useState<ServiceWorker>()
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        const check = () => {
          const controller = navigator.serviceWorker.controller
          // During the first installation WebKit can briefly expose the same
          // worker as both waiting and controlling. It isn't a new release.
          if (
            controller &&
            reg.waiting &&
            reg.waiting !== controller &&
            reg.waiting.state === 'installed'
          )
            setWorker(reg.waiting)
        }
        const watch = () => reg.installing?.addEventListener('statechange', check)
        check()
        watch()
        reg.addEventListener('updatefound', watch)
      })
      .catch((err) => console.warn('Offline support unavailable', err))
  }, [])
  if (!worker) return
  return () => {
    if (worker.state === 'activated' || worker.state === 'redundant') return location.reload()
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
    worker.postMessage('activate')
  }
}
