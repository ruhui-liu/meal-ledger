import { useLayoutEffect, useRef } from 'react'

// One same-URL entry represents the entire dialog stack. Never put form values
// in history. Browser Back invokes the top dialog's own close/discard guard.
const layers = new Set<() => void>()
const active = () => history.state?.onigiriSheet === true
const reserved = () => active() || history.state?.onigiriClosed === true
let slotUrl = ''
let scheduled = false

// Closing a dialog must be synchronous. Calling history.back() on close races
// immediate deep links on WebKit. Reuse the extra entry for the next dialog or
// route instead. Only skip it during an actual Back navigation.
function reconcile() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    if (layers.size) {
      if (!active()) {
        const state = { onigiriSheet: true }
        if (reserved()) history.replaceState(state, '', location.href)
        else history.pushState(state, '', location.href)
      }
    } else if (active()) {
      history.replaceState({ onigiriClosed: true }, '', location.href)
    }
    slotUrl = reserved() ? location.href : ''
  })
}

function onPopState() {
  const samePage = slotUrl === location.href
  slotUrl = ''
  if (reserved()) {
    // Forward or reload can return to a marker without a mounted dialog.
    reconcile()
    return
  }
  if (!samePage) return
  const top = Array.from(layers).at(-1)
  if (!top) {
    history.back()
    return
  }
  top()
  // A guard may keep the top layer open or add a confirmation.
  reconcile()
}

export function useSheetNavigation(onDismiss: () => void) {
  const dismiss = useRef(onDismiss)
  useLayoutEffect(() => {
    dismiss.current = onDismiss
  })
  useLayoutEffect(() => {
    const listener = () => dismiss.current()
    layers.add(listener)
    reconcile()
    return () => {
      layers.delete(listener)
      reconcile()
    }
  }, [])
}

export function usePageNavigation() {
  useLayoutEffect(() => {
    reconcile()
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
}

export function navigateTo(hash: string) {
  if (location.hash === hash) return
  slotUrl = ''
  if (reserved()) history.replaceState(null, '', hash)
  else history.pushState(null, '', hash)
}
