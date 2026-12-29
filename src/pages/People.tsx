import { useRef, useState } from 'react'
import {
  Camera,
  Check,
  ChevronRight,
  ImagePlus,
  PencilLine,
  QrCode,
  Trash2,
  UserRoundPlus,
  UsersRound,
  X,
} from 'lucide-react'
import { Avatar, Empty, IconButton, InlineError, MediaImage, Sheet, Spinner } from '../components/ui'
import { useApp, useTask, type Panel } from '../context'
import { canManageLedger, OwnerOnly } from '../editor/SharedAccess'
import { together } from '../together/contract'
import { activeIds, normalized, qrTypes, uid } from '../ledger'
import { payersOf } from '../calc'
import type { Ledger, Member } from '../types'
import { resizeImage } from '../media'
import * as Store from '../store'

export function Identity() {
  const { tr, d, me, identify, back, show, canWrite } = useApp()
  const { busy, run, error } = useTask()
  if (together) {
    const self = d.members.find((person) => person.id === me)
    return (
      <Sheet
        small
        title={tr('我的身份', 'My profile')}
        footer={
          <button className="btn wide" onClick={() => show({ kind: 'sync' })}>
            <UsersRound />
            {tr('查看一起记', 'Shared ledger details')}
          </button>
        }
      >
        {self && (
          <div className="person-select">
            <Avatar m={self} size={37} />
            <strong>{self.name}</strong>
          </div>
        )}
        <p className="sub">
          {tr(
            '记账身份与登录账号绑定，选择付款人不会改变记录人。',
            'Your account identifies you as the recorder, regardless of who paid.',
          )}
        </p>
      </Sheet>
    )
  }
  const select = (id: string) =>
    run(async () => {
      if (id !== me) await identify(id)
      back()
    })
  const people = d.members.filter((m) => !m.inactive || m.id === me)
  return (
    <Sheet
      small
      title={tr('我的身份', 'My profile')}
      busy={busy}
      footer={
        <>
          <InlineError error={error} />
          <button type="button" className="btn wide" onClick={() => show({ kind: 'members' })}>
            <UsersRound />
            {tr('管理成员', 'Manage people')}
          </button>
        </>
      }
    >
      <p className="sub">
        {tr(
          '本机会优先显示与你有关的往来。以后记账时，将以此身份标记记录人。',
          'Show your balances first and use this name when recording new entries.',
        )}
      </p>
      <div className="people-list">
        <button className="person-select" onClick={() => select('')} aria-pressed={!me} disabled={busy}>
          <span className="setting-icon">
            <UsersRound size={20} />
          </span>
          <strong>{tr('全员视角', 'Group view')}</strong>
          {!me && <Check />}
        </button>
        {people.map((m) => (
          <button
            className="person-select"
            key={m.id}
            disabled={busy}
            onClick={() => select(m.id)}
            aria-pressed={me === m.id}
          >
            <Avatar m={m} size={37} />
            <strong>{m.name}</strong>
            {me === m.id && <Check />}
          </button>
        ))}
        {canWrite && !people.length && (
          <button
            className="person-select"
            onClick={() => show({ kind: 'member', onSave: (m) => select(m.id) })}
          >
            <UserRoundPlus />
            {tr('新增成员', 'Add person')}
          </button>
        )}
      </div>
    </Sheet>
  )
}

function FirstGroup() {
  const { d, tr, save, back, ask, show } = useApp()
  const { busy, run, error, setError } = useTask()
  const [names, setNames] = useState('')
  const list = names
    .split(/[\n,，、;；]+/u)
    .map((s) => s.trim())
    .filter(Boolean)
  const submit = () =>
    run(async () => {
      if (!list.length) throw new Error(tr('请至少填写一个名字', 'Enter at least one name'))
      if (list.some((name) => name.length > 40))
        throw new Error(tr('每个名字最多 40 个字符', 'Use up to 40 characters per name'))
      if (new Set(list.map(normalized)).size !== list.length)
        throw new Error(tr('名字有重复，请用不同的昵称区分', 'Use different names for each person'))
      const members = list.map((name, i) => ({
        id: uid('m'),
        name,
        short: [...name].slice(0, 2).join(''),
        color: colors[i % colors.length],
      }))
      await save(
        { t: 'batch', ops: members.map((v) => ({ t: 'putMember', v })) },
        tr('添加 ' + list.length + ' 位成员', 'Add ' + list.length + ' people'),
        d,
      )
      back()
      show({ kind: 'editor' })
    })
  const dismiss = async () => {
    if (
      names.trim() &&
      !(await ask({
        title: tr('放弃添加成员？', 'Discard these names?'),
        body: tr('输入的名字还没有保存。', 'These names have not been saved.'),
        confirm: tr('放弃', 'Discard'),
        danger: true,
      }))
    )
      return
    back()
  }
  return (
    <Sheet
      small
      title={tr('添加成员', 'Add people')}
      onClose={dismiss}
      busy={busy}
      footer={
        <>
          <InlineError error={error} />
          <button
            className="btn primary wide"
            disabled={busy || !list.length}
            form="first-people"
            type="submit"
          >
            {busy ? <Spinner /> : <Check />}
            {tr('保存并记一笔', 'Save & add expense')}
          </button>
        </>
      }
    >
      <form
        id="first-people"
        className="stack"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <label className="field">
          <span>{tr('姓名或昵称', 'Names')}</span>
          <textarea
            rows={4}
            value={names}
            maxLength={2500}
            placeholder={tr('例如，小林、阿雅、晴子', 'e.g. Lin, Aya, Haru')}
            onChange={(e) => {
              setNames(e.target.value)
              setError('')
            }}
          />
          <small>
            {tr(
              '可以粘贴名单，用逗号、顿号或换行分开。',
              'Paste your list, separated by commas or new lines.',
            )}
          </small>
        </label>
        {!!list.length && (
          <div className="wrap-row first-names">
            {list.map((name, i) => (
              <span className="row" key={i}>
                <Avatar
                  size={27}
                  m={{
                    name,
                    short: [...name].slice(0, 2).join(''),
                    id: String(i),
                    color: colors[i % colors.length],
                  }}
                />
                {name}
              </span>
            ))}
          </div>
        )}
      </form>
    </Sheet>
  )
}
export function Members() {
  const { d, tr, me, show, canWrite, t } = useApp()
  const count = activeIds(d).length
  const manage = canWrite && canManageLedger()
  if (!d.members.length && manage) return <FirstGroup />
  return (
    <Sheet
      title={tr('成员与收款码', 'People & payment codes')}
      footer={
        manage ? (
          <button type="button" className="btn primary wide" onClick={() => show({ kind: 'member' })}>
            <UserRoundPlus />
            {tr('新增成员', 'Add person')}
          </button>
        ) : null
      }
    >
      {together && !manage && d.members.length > 0 && (
        <p className="sub">
          {tr(
            '如需添加成员、更换头像或收款码，请联系账本管理员。',
            'Ask the ledger owner to add people or change profile photos and payment codes.',
          )}
        </p>
      )}
      {!d.members.length && (
        <Empty title={tr('还没有成员', 'No people yet')}>
          {together
            ? tr('请联系账本管理员添加成员。', 'Ask the ledger owner to add people.')
            : tr('先添加一起分账的朋友吧。', 'Add your first group member.')}
        </Empty>
      )}
      {[false, true].map((hidden) => {
        const people = d.members.filter((m) => !!m.inactive === hidden)
        if (!people.length) return null
        return (
          <div key={String(hidden)} className="people-list">
            <div className="sub">
              {hidden
                ? tr('已隐藏，保留历史账目', 'Hidden · history preserved')
                : tr('常用成员', 'Active people')}{' '}
              · {hidden ? d.members.length - count : count}
            </div>
            {people.map((m) => {
              const codes = Object.entries(m.qr || {})
              const info = (
                <>
                  <Avatar m={m} size={40} />
                  <span className="setting-label">
                    <strong>
                      {m.name} {me === m.id && <small className="accent">{tr('我', 'Me')}</small>}
                    </strong>
                    <small>
                      {[m.short, ...codes.map(([key]) => t(key))].filter(Boolean).join(' · ')}
                    </small>
                  </span>
                </>
              )
              return manage ? (
                <button
                  key={m.id}
                  className="person-select"
                  onClick={() => show({ kind: 'member', id: m.id })}
                >
                  {info}
                  {codes.length > 0 && <QrCode size={16} />}
                  <ChevronRight size={17} />
                </button>
              ) : (
                <div key={m.id} className="person-select">
                  {info}
                  {codes.length > 0 && (
                    <IconButton
                      label={tr('查看收款码', 'Payment codes') + ' ' + m.name}
                      onClick={() =>
                        show({ kind: 'photo', title: m.name, photos: codes.map(([, src]) => src) })
                      }
                    >
                      <QrCode size={18} />
                    </IconButton>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}
    </Sheet>
  )
}

const colors = ['#C64C19', '#C2255C', '#9C36B5', '#5E5FCC', '#1C71B5', '#08758A', '#20794F', '#B46410']
function involved(d: Ledger, id: string) {
  return (
    d.bills.some(
      (b) =>
        b.createdBy === id ||
        b.split.members.includes(id) ||
        b.payer === id ||
        payersOf(b).some((p) => p.id === id),
    ) ||
    d.payments.some(
      (p) =>
        p.createdBy === id ||
        p.from === id ||
        p.to === id ||
        p.allocations?.some((a) => a.from === id || a.to === id),
    )
  )
}
export function EditMember({ panel }: { panel: Extract<Panel, { kind: 'member' }> }) {
  const { tr, t, d, me, ask, show, back, save, state } = useApp()
  const [original] = useState(d)
  const before = original.members.find((m) => m.id === panel.id)
  const [person, setPerson] = useState<Member>(
    () =>
      before || { id: uid('m'), name: '', short: '', color: colors[d.members.length % colors.length] },
  )
  const patch = (v: Partial<Member>) => setPerson((p) => ({ ...p, ...v }))
  const { busy, run, error, setError } = useTask()
  const file = useRef<HTMLInputElement>(null)
  const field = useRef('')
  const title = before ? tr('编辑成员', 'Edit person') : tr('新增成员', 'Add person')
  if (!canManageLedger()) return <OwnerOnly title={title} />
  const pick = (target: string) => {
    field.current = target
    file.current?.click()
  }
  const attach = (image: File) =>
    run(async () => {
      if (field.current === 'avatar')
        patch({ avatar: await resizeImage(image, { max: 192, square: true, quality: 0.9 }) })
      else {
        const data = await resizeImage(image, { max: 1120, quality: 0.91 })
        const key = field.current
        patch({ qr: { ...person.qr, [key]: await Store.putMedia(data, 'qr') } })
      }
    })
  const short = person.short.trim() || [...person.name.trim()].slice(0, 2).join('') || '?'
  const submit = () =>
    run(async () => {
      const name = person.name.trim()
      if (!name) throw new Error(tr('请填写成员姓名', 'Enter a name'))
      if (d.members.some((m) => m.id !== person.id && normalized(m.name) === normalized(name)))
        throw new Error(tr('已有同名成员，请换一个名称', 'Another person has this name'))
      const next = { ...person, name, short }
      if (!next.avatar) delete next.avatar
      if (!next.qr || !Object.keys(next.qr).length) delete next.qr
      if (!next.inactive) delete next.inactive
      await save({ t: 'putMember', v: next }, title + ' ' + name, original)
      back()
      panel.onSave?.(next)
    })
  const remove = () =>
    run(async () => {
      if (!before || involved(d, person.id) || me === person.id) return
      if (
        !(await ask({
          title: tr('删除成员？', 'Delete person?'),
          body:
            tr('将从当前账本移除 ', 'Remove ') +
            before.name +
            tr(' 和关联的收款码。', ' and their payment codes from this ledger.'),
          confirm: tr('删除', 'Delete'),
          danger: true,
        }))
      )
        return
      await save({ t: 'delMember', id: person.id }, tr('删除成员 ', 'Remove ') + before.name, original)
      back()
    })
  const codes = [...new Set([...qrTypes, ...Object.keys(person.qr || {})])]
  const close = async () => {
    if (
      (before ? before !== person : person.name || person.short || person.avatar || person.qr) &&
      !(await ask({
        title: tr('放弃修改？', 'Discard changes?'),
        body: tr('尚未保存的成员资料将丢失。', 'Unsaved profile changes will be lost.'),
        confirm: tr('放弃', 'Discard'),
        danger: true,
      }))
    )
      return
    back()
  }
  return (
    <Sheet
      title={title}
      busy={busy}
      onClose={close}
      footer={
        <>
          <InlineError error={error} />
          {before && !involved(d, person.id) && me !== person.id && (
            <button className="text-btn danger" disabled={busy} onClick={remove}>
              <Trash2 />
              {tr('删除成员', 'Delete person')}
            </button>
          )}
          <span className="flex" />
          <button type="submit" form="member-form" className="btn primary" disabled={busy}>
            {busy ? <Spinner /> : <Check />}
            {tr('保存成员', 'Save person')}
          </button>
        </>
      }
    >
      <input
        type="file"
        ref={file}
        accept="image/*"
        hidden
        onChange={(e) => {
          const img = e.target.files?.[0]
          e.target.value = ''
          if (img) attach(img)
        }}
      />
      <form
        id="member-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        className="stack"
      >
        <div className="row member-photo">
          <button
            type="button"
            className="avatar-edit"
            disabled={busy}
            onClick={() => pick('avatar')}
            aria-label={tr('上传头像', 'Upload profile photo')}
          >
            <Avatar size={74} m={{ ...person, short }} />
            <span>
              <Camera size={15} />
            </span>
          </button>
          {person.avatar ? (
            <div className="stack">
              <button type="button" className="btn sm" disabled={busy} onClick={() => pick('avatar')}>
                {tr('更换头像', 'Change photo')}
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                onClick={() => patch({ avatar: undefined })}
              >
                {tr('改用文字头像', 'Use initials')}
              </button>
            </div>
          ) : (
            <div className="avatar-colors" role="group" aria-label={tr('头像颜色', 'Profile color')}>
              {colors.map((color) => (
                <button
                  type="button"
                  key={color}
                  aria-label={color}
                  style={{ background: color }}
                  aria-pressed={person.color?.toLowerCase() === color.toLowerCase()}
                  onClick={() => patch({ color })}
                >
                  <Check size={17} />
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="name-inputs">
          <label className="field">
            <span>{tr('姓名或昵称', 'Name')}</span>
            <input
              maxLength={40}
              value={person.name}
              onChange={(e) => {
                patch({ name: e.target.value })
                setError('')
              }}
            />
          </label>
          <label className="field">
            <span>{tr('简称', 'Initials')}</span>
            <input
              maxLength={4}
              value={person.short}
              placeholder={short}
              onChange={(e) => patch({ short: e.target.value })}
            />
          </label>
        </div>
        <div className="field">
          <span>{tr('收款码', 'Payment codes')}</span>
          <div className="code-list">
            {codes.map((key) => {
              const src = person.qr?.[key]
              return (
                <div className="manage-row" key={key}>
                  <button
                    type="button"
                    className="row flex"
                    disabled={busy}
                    onClick={() =>
                      src
                        ? show({ kind: 'photo', title: person.name + ' · ' + t(key), photos: [src] })
                        : pick(key)
                    }
                  >
                    {src ? (
                      <MediaImage className="code-thumb" src={src} alt={t(key)} />
                    ) : (
                      <span className="setting-icon">
                        <QrCode size={19} />
                      </span>
                    )}
                    <span>{t(key)}</span>
                  </button>
                  {src ? (
                    <>
                      <IconButton
                        label={tr('更换 ', 'Replace ') + t(key)}
                        disabled={busy}
                        onClick={() => pick(key)}
                      >
                        <PencilLine size={18} />
                      </IconButton>
                      <IconButton
                        label={tr('移除 ', 'Remove ') + t(key)}
                        disabled={busy}
                        onClick={() => {
                          const next = { ...person.qr }
                          delete next[key]
                          patch({ qr: next })
                        }}
                      >
                        <X size={19} />
                      </IconButton>
                    </>
                  ) : (
                    <button type="button" className="text-btn" disabled={busy} onClick={() => pick(key)}>
                      <ImagePlus />
                      {tr('上传', 'Upload')}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <small>
            {together
              ? tr(
                  '保存后，账本成员都能查看头像和收款码。请先征得本人同意。',
                  'All ledger members can see saved photos and payment codes. Ask the person first.',
                )
              : state.mode === 'local'
                ? tr(
                    '收款码会保存在本机并包含在完整备份中。',
                    'Payment codes stay on this device and are included in full backups.',
                  )
                : tr(
                    '收款码会一同同步。公开仓库的图片可被任何人查看，删除后 Git 历史仍可能保留。',
                    'Codes will sync. Public repositories expose images to everyone, even in Git history.',
                  )}
          </small>
        </div>
        {before && (!together || before.id !== me) && (
          <label className="inline-toggle">
            <input
              type="checkbox"
              checked={!!person.inactive}
              onChange={(e) => patch({ inactive: e.target.checked })}
            />
            <span>
              {tr('隐藏成员', 'Hide person')}
              <small>
                {together
                  ? tr(
                      '隐藏后保留历史账目与往来。已绑定账号的成员不能隐藏或删除。',
                      'History and balances stay intact. People linked to accounts cannot be hidden or removed.',
                    )
                  : tr(
                      '新消费不再默认显示此人，历史和未清往来保留。',
                      'Exclude from new expenses by default. History and balances are kept.',
                    )}
              </small>
            </span>
          </label>
        )}
      </form>
    </Sheet>
  )
}
