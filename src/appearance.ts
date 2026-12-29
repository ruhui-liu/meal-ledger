import { readText, writeText } from './ledger'

export const schemes = ['system', 'light', 'dark'] as const
export type Scheme = (typeof schemes)[number]
export const themes = ['warm', 'mint', 'indigo', 'berry'] as const
export type Theme = (typeof themes)[number]
export function getTheme(): Theme {
  const saved = readText('fz.theme')
  if (saved === 'mint' || saved === 'warm' || saved === 'indigo' || saved === 'berry') return saved
  if (saved === 'play') return 'berry'
  if (['material', 'ios', 'night', 'oneui'].includes(saved)) return 'indigo'
  return 'warm'
}
export function getScheme(): Scheme {
  const saved = readText('fz.scheme')
  if (saved === 'light' || saved === 'dark') return saved
  return 'system'
}
function render() {
  const root = document.documentElement
  const scheme = getScheme()
  root.dataset.theme = getTheme()
  root.dataset.scheme = scheme
  const dark =
    scheme === 'dark' ||
    (scheme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  root.dataset.resolved = dark ? 'dark' : 'light'
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#212322' : '#ffffff')
}
export function initializeAppearance() {
  render()
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render)
  window.addEventListener('storage', (event) => {
    if (event.key === 'fz.theme' || event.key === 'fz.scheme') render()
  })
}
export function updateAppearance(key: 'theme' | 'scheme', value: Theme | Scheme) {
  writeText('fz.' + key, value)
  render()
}
