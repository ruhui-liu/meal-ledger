import { initializeAppearance } from './appearance'
import { Component, lazy, Suspense, type ReactNode } from 'react'
import { together } from './together/contract'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import * as Store from './store'
import { setRateTable } from './calc'
import { readText } from './ledger'
import './styles/base.css'
import './styles/home.css'
import './styles/records.css'
import './styles/settlement.css'
import './styles/stats.css'
import './styles/settings.css'
import './styles/editor.css'
import './styles/scan.css'

initializeAppearance()
let current = Store.getSnapshot().rates
setRateTable(current)
Store.subscribe(() => {
  const next = Store.getSnapshot().rates
  if (next !== current) setRateTable((current = next))
})

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    const en = readText('fz.lang') === 'en'
    return (
      <main className="screen-error">
        <img src="./icons/mark.svg" alt="" width={52} />
        <h1>{en ? 'Could not display this view' : '页面显示出现问题'}</h1>
        <p>{en ? 'Reload the app to reopen the ledger.' : '请重新加载账本。'}</p>
        <button
          className="btn primary"
          onClick={() => {
            location.hash = '#/'
            location.reload()
          }}
        >
          {en ? 'Reload' : '重新加载'}
        </button>
      </main>
    )
  }
}

const Gate =
  import.meta.env.MODE === 'together'
    ? lazy(() => import('./together/Gate').then((m) => ({ default: m.Gate })))
    : null
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    {Gate ? (
      <Suspense
        fallback={
          <div className="loading" role="status">
            <img width={48} height={48} src="/icons/mark.svg" alt="饭团记" />
          </div>
        }
      >
        <Gate>
          <App />
        </Gate>
      </Suspense>
    ) : (
      <App />
    )}
  </ErrorBoundary>,
)
if (!together) void Store.init()
