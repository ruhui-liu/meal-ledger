import { createElement as h, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, type AppContext, type Preferences } from '../src/context'
import { currentUser, setUser } from '../src/together/api'
import * as Store from '../src/store'
import type { Bill, Ledger, Payment } from '../src/types'
import type { Sheet } from '../src/components/ui'
import { Detail } from '../src/components/Details'
import { Editor } from '../src/editor/Editor'
import { Payers, SplitFields } from '../src/editor/Expense'
import { initialForm, makeRecord } from '../src/editor/form'
import { matchSettlement, Repayment } from '../src/editor/Payment'
import { ReceiptReview } from '../src/editor/ReceiptReview'
import { EditMember, Identity, Members } from '../src/pages/People'
import { Backup, History } from '../src/pages/Backup'
import { Balances, Pair, Settlement } from '../src/pages/Balances'
import { Home } from '../src/pages/Home'
import { Records } from '../src/pages/Records'

const mode = vi.hoisted(() => ({ shared: true }))
vi.mock('../src/together/contract', () => ({
  get together() {
    return mode.shared
  },
}))

// Render the contents of dialogs and dropdowns inline without a browser portal.
vi.mock('../src/components/ui', async (load) => ({
  ...(await load<typeof import('../src/components/ui')>()),
  Sheet: ({ title, children, footer }: ComponentProps<typeof Sheet>) =>
    h('section', null, title, children, footer),
}))
vi.mock('@radix-ui/react-dropdown-menu', () => {
  const inline = ({ children }: { children?: ReactNode }) => children
  return {
    Root: inline,
    Trigger: inline,
    Portal: inline,
    Content: inline,
    Item: inline,
    Separator: inline,
  }
})

const prefs: Preferences = {
  homeCur: 'JPY',
  lastCur: 'JPY',
  balScope: 'all',
  balMode: 'split',
  balAlgo: 'pair',
  statsMode: 'split',
  showNext: 'on',
}
const old: Bill = {
  id: 'legacy',
  kind: 'meal',
  title: 'Lunch',
  meal: '午餐',
  date: '2026-03-20',
  payer: 'b',
  createdBy: 'a',
  currency: 'JPY',
  amount: 1000,
  split: { mode: 'equal', members: ['a', 'b'] },
  method: '',
  note: '',
}
const data: Ledger = {
  version: 1,
  members: [
    { id: 'a', name: 'Aya', short: 'A' },
    { id: 'b', name: 'Bo', short: 'B', qr: { pay: 'media/qr/sample.jpg' } },
  ],
  bills: [old],
  payments: [],
  methods: ['现金'],
}
const signIn = (role: 'member' | 'owner') =>
  setUser({ role, id: 'account', memberId: 'a', name: 'Aya', email: 'a@example.test' })

function render(child: ReactNode, d = data, lang: AppContext['lang'] = 'en') {
  const value = {
    d,
    state: { ...Store.getSnapshot(), data: d, mode: mode.shared ? 'shared' : 'local', loaded: true },
    lang,
    tr: (zh, en) => (lang === 'zh' ? zh : en),
    t: (s) => s,
    member: (id) => d.members.find((m) => m.id === id)!,
    me: 'a',
    canWrite: true,
    month: '2026-03',
    prefs,
    book: 'Friends',
  } as AppContext
  return renderToStaticMarkup(h(Context.Provider, { value }, child))
}

beforeEach(() => {
  mode.shared = true
  signIn('member')
  vi.spyOn(Store, 'canEdit').mockImplementation((id) => currentUser()?.role === 'owner' || id === 'mine')
})
afterEach(() => {
  setUser(null)
  vi.restoreAllMocks()
})

describe('shared entry permissions', () => {
  it('uses server ownership even when an imported record has the signed-in member’s name', () => {
    const other = { ...old, id: 'other', createdBy: 'b' }
    const mine = { ...old, id: 'mine' }
    const d = { ...data, bills: [old, other, mine] }
    for (const id of [old.id, other.id]) {
      const detail = render(h(Detail, { id }), d)
      expect(detail).toContain('>Copy<')
      expect(detail).not.toMatch(/>Delete<|>Edit</)
      const fromLink = render(h(Editor, { options: { kind: 'editor', id } }), d)
      expect(fromLink).toContain('>Copy<')
      expect(fromLink).not.toMatch(/>Delete<|>Edit<|Save changes/)
      expect(render(h(Editor, { options: { kind: 'editor', copy: id } }), d)).not.toContain('>Copy<')
    }
    const editable = render(h(Detail, { id: mine.id }), d)
    expect(editable).toContain('>Edit<')
    expect(editable).toContain('>Delete<')
    signIn('owner')
    expect(render(h(Detail, { id: old.id }))).toContain('>Edit<')
  })

  it('limits payment editing to owned rows without using the sender as a permission check', () => {
    const payment: Payment = {
      id: 'mine',
      from: 'b',
      to: 'a',
      amount: 100,
      currency: 'JPY',
      date: old.date,
      note: '',
      method: '',
    }
    const other = { ...payment, id: 'theirs', from: 'a', to: 'b' }
    const d = { ...data, payments: [payment, other] }
    const ownRow = render(h(Detail, { id: payment.id }), d)
    expect(ownRow).toContain('>Edit<')
    expect(ownRow).toContain('>Delete<')
    expect(render(h(Detail, { id: other.id }), d)).not.toMatch(/>Delete<|>Edit</)
  })

  it('keeps exact repayments ordinary and excludes group controls, including direct panel access', () => {
    const f = {
      ...initialForm(data, 'a', prefs, { kind: 'editor', type: 'payment' }),
      date: '2026-03-21',
      to: 'b',
      amount: '500',
    }
    const record = makeRecord(f, true, 'a') as Payment
    const repayment = h(Repayment, {
      f,
      patch: vi.fn(),
      record,
      exact: true,
      setExact: vi.fn(),
      editing: false,
    })
    const pair = h(Pair, { panel: { kind: 'pair', a: 'a', b: 'b', mode: 'split' } })
    const settlement = h(Settlement, { target: { kind: 'pair', a: 'a', b: 'b', mode: 'split' } })
    expect(matchSettlement(data, f, false)).toBeNull()
    expect(render(repayment)).not.toMatch(/New member|Clear the exact balance/)
    expect(render(pair)).toContain('>Payment<')
    expect(render(pair)).not.toContain('Settle pair')
    expect(render(h(Balances))).not.toContain('settle all')
    expect(render(settlement)).not.toContain('Confirm settlement')
    signIn('owner')
    expect(matchSettlement(data, f, false)?.target.mode).toBe('split')
    expect(render(repayment)).toContain('Clear the exact balance')
    expect(render(pair)).toContain('Settle pair')
    expect(render(h(Balances))).toContain('settle all')
    expect(render(settlement)).toContain('Confirm settlement')
  })

  it('shows settlement allocations without an undo action for members', () => {
    const payment: Payment = {
      id: 'group-row',
      from: 'a',
      to: 'b',
      amount: 500,
      currency: 'JPY',
      date: old.date,
      note: '',
      method: '',
      settlementGroup: 'group',
      settlementMode: 'split',
      allocations: [{ from: 'a', to: 'b', amount: 500, currency: 'JPY', rate: 0.05 }],
    }
    const d = { ...data, payments: [payment] }
    const detail = h(Detail, { id: payment.id })
    expect(render(detail, d)).toContain('Original debts cleared')
    expect(render(detail, d)).not.toContain('Undo settlement')
    signIn('owner')
    expect(render(detail, d)).toContain('Undo settlement')
  })
})

describe('shared administration and privacy', () => {
  it('leaves people and codes visible and gates member editing in the list and the form', () => {
    const edit = h(EditMember, { panel: { kind: 'member', id: 'a' } })
    const f = initialForm(data, 'a', prefs, { kind: 'editor' })
    const payer = h(Payers, { f, patch: vi.fn(), minor: true })
    const split = h(SplitFields, { f, patch: vi.fn(), minor: true })
    expect(render(h(Members))).toContain('Payment codes Bo')
    expect(render(h(Members))).not.toContain('Add person')
    expect(render(edit)).not.toContain('Upload profile photo')
    expect(render(payer)).not.toContain('New member')
    expect(render(split)).not.toContain('add-person')
    signIn('owner')
    expect(render(h(Members))).toContain('Add person')
    expect(render(edit)).toContain('Upload profile photo')
    expect(render(edit)).not.toContain('Hide person')
    expect(render(payer)).toContain('New member')
    expect(render(split)).toContain('add-person')
  })

  it('does not offer account or ledger switching to either shared role', () => {
    for (const role of ['member', 'owner'] as const) {
      signIn(role)
      expect(render(h(Identity))).not.toContain('Group view')
      expect(render(h(Identity), data, 'zh')).toContain('记账身份与登录账号绑定')
      expect(render(h(Home))).not.toContain('Switch ledger')
    }
  })

  it('offers no dead add or repayment controls when a member is alone in the ledger', () => {
    const d = { ...data, members: data.members.slice(0, 1), bills: [] }
    const f = initialForm(d, 'a', prefs, { kind: 'editor' })
    const payer = h(Payers, { f, patch: vi.fn(), minor: true })
    expect(render(payer, d)).not.toMatch(/>Multiple<|New member/)
    expect(render(h(Balances), d)).not.toContain('>Payment<')
    signIn('owner')
    expect(render(payer, d)).toContain('New member')
    expect(render(h(Balances), d)).toContain('>Payment<')
  })

  it('limits exports and restore to owners and explains photo visibility before attachment', () => {
    const entries = h(Records, { initial: {} })
    const review = h(ReceiptReview, {
      source: { ref: 'data:image/jpeg;base64,AA==' },
      currentTitle: '',
      canAttach: true,
      onApply: vi.fn(),
      onClose: vi.fn(),
    })
    expect(render(review, data, 'zh')).toContain('识别在本机完成')
    expect(render(review)).toContain('shares it with all members')
    expect(render(entries)).not.toContain('>Export<')
    expect(render(h(Backup))).not.toMatch(/Download full backup|Restore from JSON|Export CSV/)
    expect(render(h(History))).not.toContain('GitHub')
    signIn('owner')
    expect(render(entries)).toContain('>Export<')
    expect(render(h(Backup))).toContain('Download full backup')
    expect(render(h(Backup))).toContain('Restore from JSON')
  })

  it('keeps the non-shared identity, export and edit controls without a login', () => {
    mode.shared = false
    setUser(null)
    expect(render(h(Identity))).toContain('Group view')
    expect(render(h(Home))).toContain('Switch ledger')
    expect(render(h(Backup))).toContain('Export CSV')
    expect(render(h(Detail, { id: old.id }))).toContain('>Edit<')
  })
})
