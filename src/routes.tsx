import { together } from './together/contract'
import { lazy, Suspense } from 'react'
import { Home } from './pages/Home'
import { Records, SearchDialog } from './pages/Records'
import { useApp, type Panel } from './context'
import { Spinner } from './components/ui'
import type { Filters } from './ledger'

const Scanner = lazy(() => import('./pages/Scanner'))
const Stats = lazy(() => import('./pages/Stats').then((m) => ({ default: m.Stats })))
const Editor = lazy(() => import('./editor/Editor').then((m) => ({ default: m.Editor })))
const Balances = lazy(() => import('./pages/Balances').then((m) => ({ default: m.Balances })))
const Settlement = lazy(() => import('./pages/Balances').then((m) => ({ default: m.Settlement })))
const Pair = lazy(() => import('./pages/Balances').then((m) => ({ default: m.Pair })))
const PayerSuggestion = lazy(() =>
  import('./pages/Balances').then((m) => ({ default: m.PayerSuggestion })),
)
const Detail = lazy(() => import('./components/Details').then((m) => ({ default: m.Detail })))
const Share = lazy(() => import('./components/Details').then((m) => ({ default: m.Share })))
const Photo = lazy(() => import('./components/Details').then((m) => ({ default: m.Photo })))
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })))
const Appearance = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Appearance })))
const Books = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Books })))
const Methods = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Methods })))
const Rate = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Rate })))
const Identity = lazy(() => import('./pages/People').then((m) => ({ default: m.Identity })))
const Members = lazy(() => import('./pages/People').then((m) => ({ default: m.Members })))
const EditMember = lazy(() => import('./pages/People').then((m) => ({ default: m.EditMember })))
const Sync =
  import.meta.env.MODE === 'together'
    ? lazy(() => import('./together/Sharing'))
    : lazy(() => import('./pages/Sync').then((m) => ({ default: m.Sync })))
const Backup = lazy(() => import('./pages/Backup').then((m) => ({ default: m.Backup })))
const History = lazy(() => import('./pages/Backup').then((m) => ({ default: m.History })))

export function Routes({ filters }: { filters: Filters }) {
  const { page } = useApp()
  return (
    <Suspense
      fallback={
        <div role="status" className="loading">
          <Spinner size={24} />
        </div>
      }
    >
      {page === 'home' ? (
        <Home />
      ) : page === 'bills' ? (
        <Records initial={filters} />
      ) : page === 'stats' ? (
        <Stats />
      ) : page === 'balances' ? (
        <Balances />
      ) : (
        <Settings />
      )}
    </Suspense>
  )
}
function renderPanel(panel: Panel) {
  switch (panel.kind) {
    case 'search':
      return <SearchDialog />
    case 'detail':
      return <Detail id={panel.id} />
    case 'editor':
      return <Editor options={panel} />
    case 'pair':
      return <Pair panel={panel} />
    case 'settle':
      return <Settlement target={panel.target} />
    case 'next':
      return <PayerSuggestion />
    case 'share':
      return <Share title={panel.title} text={panel.text} />
    case 'photo':
      return <Photo panel={panel} />
    case 'members':
      return <Members />
    case 'member':
      return <EditMember panel={panel} />
    case 'identity':
      return together ? <Sync /> : <Identity />
    case 'books':
      return together ? <Sync /> : <Books />
    case 'methods':
      return <Methods />
    case 'rate':
      return <Rate />
    case 'scanner':
      return <Scanner />
    case 'appearance':
      return <Appearance />
    case 'backup':
      return <Backup />
    case 'history':
      return <History />
    case 'sync':
      return <Sync />
  }
}
export function ModalRouter({ panel }: { panel: Panel }) {
  return (
    <Suspense
      fallback={
        <div role="status" className="overlay center">
          <Spinner size={24} />
        </div>
      }
    >
      {renderPanel(panel)}
    </Suspense>
  )
}
