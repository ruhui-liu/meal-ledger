import { Empty, Sheet } from '../components/ui'
import { useApp } from '../context'
import { canEdit } from '../store'
import { currentUser } from '../together/api'
import { together } from '../together/contract'

// Shared permissions belong to the signed-in account. A payer, a name on an
// imported record, or a matching member ID does not grant editing rights.
export function canManageLedger() {
  return !together || currentUser()?.role === 'owner'
}

export function canEditEntry(id: string) {
  return !together || canEdit(id)
}

export function EntryPermission() {
  const { tr } = useApp()
  return (
    <p className="hint">
      {tr(
        '只能修改或删除自己在「一起记」里新增的账目。',
        'You can only edit or delete entries you added in this shared ledger.',
      )}
    </p>
  )
}

export function OwnerOnly({ title }: { title: string }) {
  const { tr, show } = useApp()
  return (
    <Sheet title={title} small>
      <Empty
        title={tr('仅账本管理员可以操作', 'Only the ledger owner can do this')}
        action={
          <button className="btn" onClick={() => show({ kind: 'sync' })}>
            {tr('查看一起记', 'Shared ledger details')}
          </button>
        }
      />
    </Sheet>
  )
}
