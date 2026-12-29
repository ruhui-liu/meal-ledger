import { useState } from 'react'
import {
  ChevronRight,
  Cloud,
  CloudCheck,
  HardDrive,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Unplug,
} from 'lucide-react'
import { useApp, useTask } from '../context'
import { InlineError, Sheet, Spinner } from '../components/ui'
import * as Store from '../store'

type TestResult = Awaited<ReturnType<typeof Store.testConnection>>
function Connect({ onClose }: { onClose: () => void }) {
  const { tr, close, toast, ask } = useApp()
  const [current] = useState(Store.getConfig)
  const [form, setForm] = useState({
    owner: current.owner,
    repo: current.repo,
    branch: current.branch,
    basePath: current.basePath,
    token: '',
  })
  const [keep, setKeep] = useState(!!current.token)
  const { run, busy, error, setError } = useTask()
  const [feedback, setFeedback] = useState<TestResult>()
  const field = (key: keyof typeof form) => ({
    value: form[key],
    disabled: busy,
    autoComplete: 'off',
    spellCheck: false,
    autoCapitalize: 'off',
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setForm({ ...form, [key]: event.target.value })
      if (['owner', 'repo', 'token'].includes(key)) setKeep(false)
      setFeedback(undefined)
      setError('')
    },
  })
  const test = (save: boolean) =>
    run(async () => {
      const config = { ...form, token: (keep ? current.token : form.token).trim() }
      const result = await Store.testConnection(config)
      setFeedback(result)
      if (!save || !result.ok) return
      const changing =
        current.owner !== config.owner.trim() ||
        current.repo !== config.repo.trim() ||
        current.branch !== config.branch.trim() ||
        current.basePath !== config.basePath.trim()
      const warnings = [
        changing &&
          tr(
            '将打开远端账本。本机原有账目会独立保留，不会自动上传。',
            'The remote ledger will open. Your existing device ledger stays separate and will not be uploaded.',
          ),
        config.token &&
          result.private !== true &&
          tr(
            '这是公开仓库，提交的记录、照片和收款码可能被任何人查看。',
            'This repository is public. Entries, images and payment codes you sync may be visible to anyone.',
          ),
        config.token &&
          !result.canPush &&
          tr(
            '尚未确认写权限。若同步失败，修改会保留在本机等待重试。',
            'Write access is unconfirmed. Failed uploads will stay queued on this device.',
          ),
      ].filter(Boolean)
      if (
        warnings.length &&
        !(await ask({
          title: tr('确认连接？', 'Connect to this repository?'),
          body: (
            <div className="stack">
              <strong>
                {form.owner}/{form.repo} · {form.branch}
              </strong>
              {warnings.map((v, i) => (
                <p key={i}>{v}</p>
              ))}
            </div>
          ),
          confirm: tr('连接', 'Connect'),
        }))
      )
        return
      await Store.saveConfig(config)
      const issue = Store.getSnapshot().error
      if (issue) throw new Error(issue)
      close()
      toast(
        config.token
          ? tr('已连接 GitHub', 'Connected to GitHub')
          : tr('已切换到只读模式', 'Opened in read-only mode'),
      )
    })
  return (
    <Sheet
      title={tr('连接 GitHub', 'Connect GitHub')}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <InlineError error={error || (!feedback?.ok ? feedback?.message : '')} />
          {feedback?.ok && !error && (
            <div className="notice success">
              <CloudCheck size={16} />
              {feedback.message}
            </div>
          )}
          <button className="btn" type="button" disabled={busy} onClick={() => test(false)}>
            {tr('测试连接', 'Test connection')}
          </button>
          <button className="btn primary" type="submit" form="connect-form" disabled={busy}>
            {busy && <Spinner />}
            {tr('保存连接', 'Save connection')}
          </button>
        </>
      }
    >
      <form
        className="stack"
        id="connect-form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          test(true)
        }}
      >
        <p className="sub">
          {tr(
            '连接已有的 GitHub 账本。公开仓库可留空 Token 以只读方式打开。',
            'Connect to an existing GitHub ledger. Leave the token empty for read-only access to a public repository.',
          )}
        </p>
        <div className="sync-fields">
          <label className="field">
            <span>{tr('仓库所有者', 'Owner')}</span>
            <input {...field('owner')} placeholder="username" required />
          </label>
          <label className="field">
            <span>{tr('仓库名', 'Repository')}</span>
            <input {...field('repo')} placeholder="meal-ledger" required />
          </label>
        </div>
        <div className="sync-fields">
          <label className="field">
            <span>{tr('分支', 'Branch')}</span>
            <input {...field('branch')} placeholder="main" required />
          </label>
          <label className="field">
            <span>{tr('主账本路径', 'Main ledger path')}</span>
            <input {...field('basePath')} placeholder="data/ledger.json" required />
          </label>
        </div>
        <div className="field">
          <label className="row label" htmlFor="sync-token">
            <KeyRound size={15} /> GitHub Token
          </label>
          <input
            id="sync-token"
            type="password"
            {...field('token')}
            autoComplete="new-password"
            placeholder={
              keep ? tr('已保存，留空保留', 'Saved, leave blank to keep') : tr('可选', 'Optional')
            }
          />
          {keep && (
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              onClick={() => {
                setKeep(false)
                setFeedback(undefined)
              }}
            >
              {tr('清除已保存的 Token', 'Remove saved token')}
            </button>
          )}
        </div>
        <small>
          {tr(
            '建议使用只授权这个仓库的细粒度 Token，授予 Contents 读写权限。测试连接只读取数据。',
            'Use a fine-grained token limited to this repository with Contents read/write permission. Tests are read-only.',
          )}
        </small>
        <div className="notice">
          <ShieldAlert size={16} />
          {tr(
            'Token 会保存在此浏览器，只有可信设备和网站才适合使用。公开仓库会公开所有同步的内容。',
            'Tokens are stored in this browser. Use only on trusted devices and sites. Synced content is public in a public repository.',
          )}
        </div>
      </form>
    </Sheet>
  )
}

function Review({ review, onClose }: { review: Store.PendingReview; onClose: () => void }) {
  const { tr, close, toast, ask } = useApp()
  const [choices, setChoices] = useState<Record<string, Store.PendingChoice>>({})
  const { error, busy, run } = useTask()
  const apply = () =>
    run(async () => {
      if (
        !(await ask({
          title: tr('合并并同步？', 'Merge and sync?'),
          body: tr(
            '未选择的版本将被舍弃，其余无冲突的修改会一并保留。',
            'Unselected versions will be discarded. Non-conflicting changes are kept.',
          ),
          confirm: tr('确认合并', 'Merge'),
        }))
      )
        return
      const done = await Store.resolvePending(review, choices)
      toast(
        done ? tr('已合并并同步', 'Merged and synced') : tr('已合并，等待同步', 'Merged, sync pending'),
        done ? 'success' : 'info',
      )
      close()
    })
  return (
    <Sheet
      title={tr('核对待同步修改', 'Review pending edits')}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <InlineError error={error} />
          <button className="btn" onClick={onClose} disabled={busy}>
            {tr('返回', 'Back')}
          </button>
          <button
            className="btn primary"
            onClick={apply}
            disabled={busy || review.conflicts.some((x) => !choices[x.id])}
          >
            {busy && <Spinner />}
            {tr('合并并同步', 'Merge and sync')}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="sub">
          {tr(
            '共 ' + review.pending + ' 项本机修改，发现 ' + review.conflicts.length + ' 处冲突。',
            review.pending + ' pending edits, ' + review.conflicts.length + ' conflicts.',
          )}
        </p>
        {review.conflicts.map((c, i) => (
          <section key={c.id} className="review-card stack">
            <h3>
              {i + 1}. {c.title}
            </h3>
            <p className="sub">{c.reason}</p>
            {(['local', 'remote'] as const).map((choice) => (
              <label key={choice} className="inline-toggle">
                <input
                  type="radio"
                  name={'conflict-' + i}
                  disabled={busy || (choice === 'local' && !c.allowLocal)}
                  checked={choices[c.id] === choice}
                  onChange={() => setChoices({ ...choices, [c.id]: choice })}
                />
                <span>
                  {choice === 'local' ? tr('保留本机', 'Keep local') : tr('保留远端', 'Keep remote')}
                  <small>{c[choice]}</small>
                </span>
              </label>
            ))}
          </section>
        ))}
      </div>
    </Sheet>
  )
}

export function Sync() {
  const { state, tr, lang, show, toast, ask, close } = useApp()
  const config = Store.getConfig()
  const [connecting, setConnecting] = useState(false)
  const [review, setReview] = useState<Store.PendingReview>()
  const { busy, error, run } = useTask()
  const local = state.mode === 'local'
  const refresh = () =>
    run(async () => {
      await Store.refresh()
      const current = Store.getSnapshot()
      if (current.error || current.pending) return
      toast(local ? tr('已重新读取本地数据', 'Reloaded device data') : tr('同步完成', 'Sync complete'))
    })
  const disconnect = () =>
    run(async () => {
      if (
        !(await ask({
          title: tr('切换到本地账本？', 'Switch to on-device storage?'),
          body: tr(
            '本机将断开 GitHub 连接并清除当前 Token。远端的资料保留在原仓库，本地账本单独保存。如需迁移，请先下载完整备份。',
            'Disconnect GitHub and clear this device’s token. The remote ledger stays in the repository. On-device ledgers are separate. Download a full backup first to migrate.',
          ),
          confirm: tr('切换到本地', 'Use on device'),
        }))
      )
        return
      await Store.saveConfig({ owner: '', repo: '', token: '' })
      close()
      toast(tr('已切换到本地账本', 'Using device ledger'))
    })
  const discard = () =>
    run(async () => {
      if (
        !(await ask({
          title: tr('放弃全部待同步修改？', 'Discard all pending changes?'),
          body: tr(
            '此操作会删除 ' + state.pending + ' 次尚未同步的修改和关联附件，无法撤销。建议先备份。',
            'This permanently removes ' +
              state.pending +
              ' pending edits and their associated files. Back up first.',
          ),
          confirm: tr('确认放弃', 'Discard edits'),
          danger: true,
        }))
      )
        return
      await Store.discardPending()
      toast(tr('已放弃待同步修改', 'Pending changes discarded'))
    })
  if (review) return <Review review={review} onClose={() => setReview(undefined)} />
  if (connecting) return <Connect onClose={() => setConnecting(false)} />
  return (
    <Sheet
      title={tr('存储与同步', 'Storage & sync')}
      busy={busy}
      footer={
        <>
          <InlineError error={error || state.error} />
          <button type="button" className="btn" disabled={busy} onClick={refresh}>
            {busy ? <Spinner /> : <RefreshCw />}
            {local ? tr('刷新', 'Refresh') : tr('立即同步', 'Sync now')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => setConnecting(true)}
          >
            {local ? tr('连接 GitHub', 'Connect GitHub') : tr('管理连接', 'Connection settings')}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="setting-inset row">
          <span className="setting-icon">{local ? <HardDrive /> : <Cloud />}</span>
          <span className="setting-label">
            <strong>{local ? tr('本地保存', 'On device') : config.owner + '/' + config.repo}</strong>
            <small>
              {local
                ? tr('仅在此浏览器可用', 'Only in this browser')
                : config.branch +
                  ' · ' +
                  config.path +
                  ' · ' +
                  (state.mode === 'readonly' ? tr('只读', 'Read only') : 'GitHub')}
            </small>
          </span>
        </div>
        <p className="sub">
          {local
            ? tr(
                '账目保存在此设备的浏览器内。清除网站数据、退出隐私浏览或换设备可能会丢失修改，建议定期备份。',
                'Entries stay in this browser. Clearing site data, leaving private browsing or changing devices may lose changes. Back up regularly.',
              )
            : state.mode === 'readonly'
              ? tr(
                  '当前以只读方式查看。连接有写入权限的 GitHub Token 可共同记账，也可以切换到本地独立使用。',
                  'Connect a token with write access to collaborate, or switch to separate on-device storage.',
                )
              : tr(
                  '修改先存入本机，再同步到 GitHub。此账本的照片和收款码也会同步，请确认仓库的公开范围。',
                  'Edits save to this device before syncing to GitHub. Photos and payment codes sync too. Check repository visibility.',
                )}
        </p>
        {!local && state.lastSync && (
          <small>
            {tr('最近同步 ', 'Last sync ')}
            {new Date(state.lastSync).toLocaleString(lang === 'en' ? 'en-GB' : 'zh-CN')}
          </small>
        )}
        {!!state.pending && (
          <div className="stack">
            <p className="notice">
              {tr('有 ' + state.pending + ' 项修改尚未上传。', state.pending + ' unsynced edits.')}
            </p>
            {state.mode === 'github' && (
              <button
                className={'btn ' + (state.conflict ? 'primary' : 'soft')}
                disabled={busy}
                onClick={() => run(async () => setReview(await Store.reviewPending()))}
              >
                {tr('核对待同步修改', 'Review pending changes')}
              </button>
            )}
            <button type="button" className="text-btn danger" disabled={busy} onClick={discard}>
              {tr('放弃全部待同步修改', 'Discard pending changes')}
            </button>
          </div>
        )}
        <button
          type="button"
          className="btn wide"
          disabled={busy}
          onClick={() => show({ kind: 'backup' })}
        >
          {tr('备份与导入', 'Backup & import')}
          <ChevronRight />
        </button>
        {!local && (
          <button
            type="button"
            className="text-btn"
            disabled={busy || !!state.pending}
            onClick={disconnect}
          >
            <Unplug />
            {tr('断开连接，使用本地账本', 'Disconnect and use device storage')}
          </button>
        )}
      </div>
    </Sheet>
  )
}
