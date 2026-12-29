import { useEffect, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  FileJson,
  FileSpreadsheet,
  History as HistoryIcon,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react'
import { useApp, useTask } from '../context'
import { canManageLedger, OwnerOnly } from '../editor/SharedAccess'
import { together } from '../together/contract'
import { Empty, InlineError, Sheet, Spinner } from '../components/ui'
import { download, ledgerSummary, parseBackup, toCsv } from '../backup'
import { errorText, today } from '../ledger'
import * as Store from '../store'

export function Backup() {
  const { d, tr, lang, book, ask, save, canWrite, close, state, toast } = useApp()
  const { busy, error, run } = useTask()
  const file = useRef<HTMLInputElement>(null)
  if (!canManageLedger()) return <OwnerOnly title={tr('备份与导入', 'Backup & import')} />
  const baseName = book + '-' + today()
  const exportFull = () =>
    run(async () => {
      const data = await Store.exportLedger()
      download(baseName, JSON.stringify(data, null, 2))
      toast(tr('完整备份已生成', 'Backup ready'))
    })
  const importData = (source: File) =>
    run(async () => {
      const data = parseBackup(await source.text(), lang)
      const summary = ledgerSummary(data, lang)
      const question = (
        <div className="stack">
          <p>
            {tr(
              '将用这个文件替换「' + book + '」的全部内容。请先备份当前账本。',
              'This file will replace all entries in “' + book + '”. Back up the current ledger first.',
            )}
          </p>
          <strong>{summary.text}</strong>
          {summary.external && (
            <p className="notice">
              {together
                ? tr(
                    '部分图片只有路径。如图片不在当前账本中，请改用包含图片的完整备份。',
                    'Some images are linked by path. Use a full backup if they are missing from this ledger.',
                  )
                : tr(
                    '此文件只保存了部分图片的路径。请确认原来的图片仍在同一数据目录。',
                    'Some images are referenced by path. Make sure they exist in the same data directory.',
                  )}
            </p>
          )}
          {state.mode === 'github' && (
            <p className="notice">
              {tr(
                '导入会同步到 GitHub，共享此账本的所有人都将看到修改。',
                'This will sync to GitHub and affect everyone who shares this ledger.',
              )}
            </p>
          )}
          {together && (
            <p className="notice">
              {tr(
                '替换会影响所有成员。备份中须保留已绑定账号的成员及其原有编号。',
                'This affects everyone. The backup must keep each linked member and their original ID.',
              )}
            </p>
          )}
        </div>
      )
      if (
        !(await ask({
          title: tr('替换当前账本？', 'Replace this ledger?'),
          body: question,
          confirm: tr('确认替换', 'Replace ledger'),
          danger: true,
        }))
      )
        return
      await save({ t: 'replaceAll', v: data }, tr('导入账本备份', 'Restore ledger backup'), d)
      close()
    })
  return (
    <Sheet title={tr('备份与导入', 'Backup & import')} busy={busy}>
      <div className="stack backup-panel">
        <div className="setting-inset">
          <strong>{book}</strong>
          <p className="sub">{ledgerSummary(d, lang).text}</p>
        </div>
        <div className="stack">
          <button className="btn primary wide" disabled={busy || !state.loaded} onClick={exportFull}>
            {busy ? <Spinner /> : <ArrowDownToLine />}
            {tr('下载完整备份', 'Download full backup')}
          </button>
          <small className="row">
            <ShieldCheck size={17} />
            {together
              ? tr(
                  '备份包含照片和收款码，不含登录账号。请妥善保管。',
                  'Backups include photos and payment codes. Sign-in accounts are excluded. Keep this file private.',
                )
              : tr(
                  'JSON 包含照片和收款码，请妥善保管。不含同步密钥。',
                  'JSON includes photos and payment codes. Keep it private. Sync credentials are excluded.',
                )}
          </small>
          <button
            className="btn wide"
            disabled={busy}
            onClick={() => download(baseName, toCsv(d, lang), 'csv')}
          >
            <FileSpreadsheet />
            {tr('导出 CSV 明细', 'Export CSV')}
          </button>
          <button
            className="btn wide"
            disabled={busy}
            onClick={() => download(baseName + '-ledger', JSON.stringify(d, null, 2))}
          >
            <FileJson />
            {tr('导出原始账本 JSON', 'Export raw ledger JSON')}
          </button>
          <small>
            {together
              ? tr(
                  '原始文件保留图片路径。如需迁移到其他账本，请下载完整备份。',
                  'Raw JSON keeps image paths. Download a full backup to move to a different ledger.',
                )
              : tr(
                  '原始账本保留原来的图片路径，适合同一仓库内迁移。',
                  'Raw exports preserve image paths for use within the same repository.',
                )}
          </small>
        </div>
        {canWrite && (
          <div className="stack import-area">
            <input
              hidden
              ref={file}
              type="file"
              accept=".json,application/json"
              onChange={(event) => {
                const selected = event.target.files?.[0]
                event.target.value = ''
                if (selected) importData(selected)
              }}
            />
            <button className="btn wide" disabled={busy} onClick={() => file.current?.click()}>
              <ArrowUpFromLine />
              {tr('从 JSON 恢复', 'Restore from JSON')}
            </button>
            <small>
              {together
                ? tr(
                    '恢复会替换所有成员的账目。文件校验后需再次确认。',
                    'Restoring replaces entries for everyone. Review the file before confirming.',
                  )
                : tr(
                    '兼容旧版饭账本。会先校验备份，再由你确认替换当前账本。',
                    'Supports backups from the old Meal Ledger. Review the validated backup before replacing this ledger.',
                  )}
            </small>
          </div>
        )}
        <InlineError error={error} />
      </div>
    </Sheet>
  )
}

export function History() {
  const { state, canWrite, lang, tr, ask, toast } = useApp()
  const { busy, error, setError, run } = useTask()
  const [items, setItems] = useState<Store.HistoryEntry[]>()
  const [working, setWorking] = useState('')
  const revision = together ? state.data : state.ledger
  useEffect(() => {
    let canceled = false
    Store.history()
      .then((records) => {
        if (!canceled) setItems(records)
      })
      .catch((e) => {
        if (!canceled) setError(errorText(e))
      })
    return () => {
      canceled = true
    }
  }, [revision])
  const undo = (item: Store.HistoryEntry) =>
    run(async () => {
      if (
        !(await ask({
          title: tr('撤销这次修改？', 'Undo this change?'),
          body: (
            <div className="stack">
              <b>{item.message}</b>
              <p>
                {together
                  ? tr(
                      '撤销会更新所有成员看到的账本，请先核对这次修改。',
                      'Undoing this change updates the ledger for everyone. Check the details first.',
                    )
                  : tr(
                      '只撤销本次涉及的内容。若同一条记录有后续修改，将停止撤销。',
                      'Only the selected change will be reversed. A newer edit to the same record may prevent undo.',
                    )}
              </p>
            </div>
          ),
          confirm: tr('确认撤销', 'Undo'),
        }))
      )
        return
      setWorking(item.sha)
      const synced = await Store.undo(item)
      toast(synced ? tr('已撤销', 'Undone') : tr('已撤销，等待同步', 'Undone, sync pending'))
      if (!together) setItems(await Store.history())
      setWorking('')
    })
  return (
    <Sheet
      title={tr('修改历史', 'Change history')}
      busy={busy}
      footer={error ? <InlineError error={error} /> : null}
    >
      <div className="stack">
        <p className="sub">
          {together
            ? tr(
                '最近 40 次账本修改，仅账本管理员可撤销。',
                'The last 40 ledger changes. Only the ledger owner can undo changes.',
              )
            : state.mode === 'local'
              ? tr('保留本机最近 40 次修改。', 'Showing the last 40 edits on this device.')
              : tr('展示 GitHub 上最近 40 次账本修改。', 'The last 40 ledger changes on GitHub.')}
        </p>
        {state.pending > 0 && (
          <p className="notice">
            {tr('请先同步本机修改，再撤销历史记录。', 'Sync this device before undoing changes.')}
          </p>
        )}
        {!items && !error && (
          <div className="center">
            <Spinner />
          </div>
        )}
        {items && !items.length && <Empty title={tr('还没有修改记录', 'No changes yet')} />}
        <div className="revision-list">
          {items?.map((item) => (
            <div key={item.sha} className="manage-row">
              <span className="setting-icon">
                <HistoryIcon size={18} />
              </span>
              <span className="setting-label">
                <strong>{item.message}</strong>
                <small>
                  {[
                    item.author,
                    item.date
                      ? new Date(item.date).toLocaleString(lang === 'en' ? 'en-GB' : 'zh-CN', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {canWrite && canManageLedger() && item.parent && (
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy || state.pending > 0}
                  onClick={() => undo(item)}
                >
                  {busy && working === item.sha ? <Spinner /> : <RotateCcw />}
                  {tr('撤销', 'Undo')}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </Sheet>
  )
}
