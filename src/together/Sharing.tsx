import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  CloudCheck,
  Copy,
  Download,
  Link2,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Share2,
  ShieldCheck,
  UserCheck,
  UserRoundPlus,
  UsersRound,
} from 'lucide-react'
import { inviteImages } from './inviteImage'
import { Avatar, IconButton, InlineError, Segmented, Sheet, Spinner } from '../components/ui'
import { useApp, useTask } from '../context'
import { activeIds, errorText } from '../ledger'
import * as Store from '../store'
import { api, currentUser, siteOnline } from './api'
import type { AccessList, InviteInfo, InviteSecret } from './contract'
import { signOut } from './Gate'

type View = 'invite' | 'requests' | 'people'
type Decision = 'approve' | 'deny' | 'remove' | 'revoke'
const codes = new Map<string, InviteSecret>()
const link = (secret: InviteSecret) => location.origin + '/#/join/' + secret.token
const date = (time: number, lang: string) =>
  new Date(time).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

function Account() {
  const account = currentUser()!
  const { tr, member, me, state, lang } = useApp()
  const owner = account.role === 'owner'
  const { busy, error, run } = useTask()
  return (
    <section className="team-account">
      <div className="team-person">
        <Avatar id={me} size={46} />
        <div className="team-body">
          <strong>{member(me).name}</strong>
          <small>{account.email}</small>
        </div>
        <span className="team-role">{owner ? tr('管理员', 'Owner') : tr('成员', 'Member')}</span>
      </div>
      <p>
        {owner
          ? tr(
              '你可以管理成员和邀请，修改所有账目。',
              'You can manage people, invitations and all entries.',
            )
          : tr(
              '可以查看整个账本，新增消费和还款，修改或删除自己新增的账目。更换身份请联系管理员。',
              'View the ledger and add expenses or payments. You can change your own entries. Contact the owner to change your profile.',
            )}
      </p>
      <div className="team-sync">
        <span>
          <CloudCheck size={16} />
          {state.error
            ? tr('同步异常', 'Sync issue')
            : state.lastSync
              ? tr('最近同步 ', 'Synced ') + date(state.lastSync, lang)
              : tr('正在连接', 'Connecting')}
        </span>
        <IconButton
          label={tr('刷新账本', 'Refresh ledger')}
          disabled={busy}
          onClick={() => void run(() => Store.refresh())}
        >
          {busy ? <Spinner /> : <RefreshCw size={16} />}
        </IconButton>
      </div>
      <InlineError error={error || state.error} />
      <a className="team-signout" target="_top" href={signOut}>
        <LogOut size={15} />
        {tr('退出当前账号', 'Sign out')}
      </a>
    </section>
  )
}

function InviteCard({
  secret,
  back,
  revoke,
  busy,
}: {
  secret: InviteSecret
  back: () => void
  revoke: () => void
  busy: boolean
}) {
  const { tr, lang, member, toast } = useApp()
  const [images, setImages] = useState<{ image: string; download: string }>()
  const logo = useRef<HTMLImageElement>(null)
  const [error, setError] = useState('')
  const [manual, setManual] = useState(false)
  const url = link(secret)
  const who = secret.memberId ? member(secret.memberId).name : ''
  const title = who
    ? tr(who + ' 的专属邀请', 'Invitation for ' + who)
    : tr('聚餐邀请码', 'Group invitation')
  useEffect(() => {
    let active = true
    inviteImages(url, !!secret.memberId, secret.expires, lang === 'en', logo.current)
      .then((data) => {
        if (active) setImages(data)
      })
      .catch(() => {
        if (active)
          setError(
            tr('二维码生成失败，请复制链接。', 'Could not create the QR code. Copy the link instead.'),
          )
      })
    return () => {
      active = false
    }
  }, [url, secret.memberId, secret.expires, lang])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      toast(tr('已复制邀请链接', 'Invite link copied'))
    } catch {
      setManual(true)
    }
  }
  const share = async () => {
    if (!navigator.share) return copy()
    try {
      await navigator.share({
        title: tr('饭团记 · 一起记', 'Onigiri · Together'),
        text: who
          ? tr(
              '给' + who + '的专属邀请，请用自己的 ChatGPT 账号登录，不要转发。',
              'For ' + who + ' only. Sign in with ChatGPT and keep this link private.',
            )
          : tr(
              '和我一起记账吧，打开链接用 ChatGPT 登录并申请加入。',
              'Join our shared ledger. Sign in with ChatGPT to request access.',
            ),
        url,
      })
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) await copy()
    }
  }
  return (
    <section className="team-code">
      <button className="text-btn" onClick={back}>
        <ChevronLeft />
        {tr('返回邀请管理', 'All invitations')}
      </button>
      <div className="invite-print">
        <div className="team-title">
          <img ref={logo} src="/icons/mark.svg" alt="" width={29} height={29} />
          <h3>{title}</h3>
        </div>
        {images ? (
          <img
            className="team-qr"
            src={images.image}
            alt={tr('加入账本二维码', 'Invitation QR code')}
            width={226}
            height={226}
          />
        ) : (
          <Spinner />
        )}
        <strong>{tr('扫码后用 ChatGPT 登录', 'Scan and sign in with ChatGPT')}</strong>
        <p>
          {who
            ? secret.email
              ? tr('仅限 ', 'Only for ') + secret.email
              : tr('仅第一次确认有效，请私发给本人。', 'Single use. Send privately to the recipient.')
            : tr('多人可扫，管理员逐一确认。', 'Each person needs approval from the owner.')}
        </p>
        <small>
          {tr('有效期至 ', 'Expires ')}
          {date(secret.expires, lang)}
        </small>
      </div>
      <InlineError error={error} />
      <div className="code-actions">
        {typeof navigator.share === 'function' && (
          <button className="btn primary" onClick={() => void share()}>
            <Share2 />
            {tr('分享', 'Share')}
          </button>
        )}
        <button
          className={'btn ' + (typeof navigator.share === 'function' ? '' : 'primary')}
          onClick={() => void copy()}
        >
          <Copy />
          {tr('复制链接', 'Copy link')}
        </button>
        {images && (
          <a download="Onigiri-Invitation.png" href={images.download} className="btn">
            <Download />
            {tr('保存图片', 'Save QR')}
          </a>
        )}
      </div>
      {manual && (
        <label className="field">
          <span>{tr('长按复制邀请链接', 'Select and copy the link')}</span>
          <input readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      )}
      <button className="text-btn neg" disabled={busy} onClick={revoke}>
        {tr('撤销此邀请', 'Revoke invitation')}
      </button>
    </section>
  )
}

export default function Sharing() {
  const { tr, state } = useApp()
  const owner = currentUser()?.role === 'owner'
  return owner ? (
    <Management key={currentUser()!.id} initial={state.requests ? 'requests' : 'invite'} />
  ) : (
    <Sheet title={tr('我的共享账本', 'My shared ledger')} small>
      <Account />
    </Sheet>
  )
}

function Management({ initial }: { initial: View }) {
  const { tr, d, member, state, lang, ask, toast, show } = useApp()
  const [view, setView] = useState<View>(initial)
  const [details, setDetails] = useState<AccessList>()
  const [group, setGroup] = useState(true)
  const [person, setPerson] = useState('')
  const [email, setEmail] = useState('')
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [secret, setSecret] = useState<InviteSecret>()
  const [fetchError, setFetchError] = useState('')
  const [hours, setHours] = useState(24)
  const [refreshing, setRefreshing] = useState(false)
  const version = useRef(0)
  const { busy, run, error, setError } = useTask()
  const latestSecret = useRef(secret)
  latestSecret.current = secret
  const refresh = useCallback(async () => {
    const ticket = ++version.current
    setRefreshing(true)
    try {
      const next = await api<AccessList>('/manage')
      if (ticket !== version.current) return
      setFetchError('')
      setDetails(next)
      for (const key of codes.keys()) if (!next.invites.some((i) => i.id === key)) codes.delete(key)
      const old = latestSecret.current
      if (old && !next.invites.some((i) => i.id === old.id)) {
        setSecret(undefined)
        if (old.memberId && next.accounts.some((a) => a.memberId === old.memberId)) {
          setView('people')
          toast(tr('朋友已加入账本', 'Your friend joined the ledger'))
        }
      }
    } catch (reason) {
      if (ticket === version.current) setFetchError(errorText(reason))
    } finally {
      if (ticket === version.current) setRefreshing(false)
    }
  }, [lang])
  useEffect(() => {
    void refresh()
    const poll = () => {
      if (!document.hidden && siteOnline()) void refresh()
    }
    const timer = setInterval(poll, 6500)
    document.addEventListener('visibilitychange', poll)
    return () => {
      version.current++
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [refresh])
  useEffect(() => {
    if (details && typeof state.requests === 'number' && state.requests !== details.requests.length)
      void refresh()
  }, [state.requests])
  const people = activeIds(d).filter((id) => !details?.accounts.some((a) => a.memberId === id))
  const invites = details?.invites ?? []
  const pending = details?.requests ?? []
  const findCode = (id: string) => invites.find((v) => v.memberId === id)
  const target = group ? '' : person
  const existing = group || target ? findCode(target) : undefined
  const canShow = (inv: InviteInfo) => codes.has(inv.id) || (!inv.memberId && details?.groupAvailable)
  const hasCode = existing && canShow(existing)
  const openCode = (inv: InviteInfo) =>
    run(async () => {
      const code = codes.get(inv.id) ?? (await api<InviteSecret>('/group-code', { id: inv.id }))
      if (code.id !== inv.id) return
      codes.set(inv.id, code)
      setSecret(code)
    })
  const activate = (next: View) => {
    setError('')
    setSecret(undefined)
    setView(next)
  }

  const issue = () =>
    run(async () => {
      if (
        existing &&
        !(await ask({
          title: tr('替换旧邀请？', 'Replace the previous code?'),
          body: group
            ? tr(
                '之前的聚餐码和它尚未处理的申请会一起失效，已加入的成员不受影响。',
                'The previous code and its pending requests will expire. Joined members are unaffected.',
              )
            : tr(
                '之前发给这位成员的链接和二维码会立即失效。',
                'The previous link and QR code for this person will stop working.',
              ),
          confirm: tr('重新生成', 'Replace code'),
        }))
      )
        return
      version.current++
      const created = await api<InviteSecret>('/invites', {
        memberId: target,
        email: group ? undefined : email.trim(),
        hours,
      })
      codes.set(created.id, created)
      latestSecret.current = created
      setSecret(created)
      setEmail('')
      await refresh()
    })

  const action = (kind: Decision, id: string, memberId?: string) =>
    run(async () => {
      const item = pending.find((p) => p.id === id)
      const approve = kind === 'approve'
      const prompt = {
        approve: [
          tr('确认绑定这个成员？', 'Link this account?'),
          tr(
            '将 ' +
              item?.name +
              '（' +
              item?.email +
              '）绑定为「' +
              member(memberId || '').name +
              '」。对方可以查看全部账目、照片和收款码。',
            'Link ' +
              item?.email +
              ' to ' +
              member(memberId || '').name +
              '? They will see all entries, photos and payment codes.',
          ),
          tr('确认加入', 'Approve'),
        ],
        deny: [
          tr('拒绝这次申请？', 'Decline request?'),
          tr('申请人将无法通过本次申请查看账本。', 'The applicant will not receive access.'),
          tr('拒绝申请', 'Decline'),
        ],
        revoke: [
          tr('撤销这个邀请？', 'Revoke invitation?'),
          tr(
            '链接和二维码将立即失效，关联的待处理申请也会取消。已加入的成员不受影响。',
            'Cancels the code and related pending requests. Joined members are unaffected.',
          ),
          tr('撤销邀请', 'Revoke'),
        ],
        remove: [
          tr('移除此账号？', 'Remove this account?'),
          tr(
            '对方将无法继续访问账本。原成员、历史账目和余额都会保留。',
            'This person loses access. Their profile, entries and balances stay intact.',
          ),
          tr('移除权限', 'Remove access'),
        ],
      }[kind]
      if (!(await ask({ title: prompt[0], body: prompt[1], confirm: prompt[2], danger: !approve })))
        return
      version.current++
      try {
        await api('/' + kind, { id, memberId })
        if (kind === 'revoke') {
          codes.delete(id)
          setSecret(undefined)
        }
        toast(
          approve
            ? tr('已同意加入', 'Access granted')
            : kind === 'remove'
              ? tr('已移除访问权限', 'Access removed')
              : kind === 'deny'
                ? tr('已拒绝申请', 'Request declined')
                : tr('已撤销邀请', 'Invitation revoked'),
        )
      } finally {
        await refresh()
      }
    })
  const addPerson = (id?: string) =>
    show({
      kind: 'member',
      onSave: (m) => {
        if (id) setSelected((old) => ({ ...old, [id]: m.id }))
        else {
          setPerson(m.id)
          setGroup(false)
        }
        void refresh()
      },
    })
  const picker = (value: string, choose: (value: string) => void, id?: string) => (
    <div className="team-picker">
      <select
        aria-label={tr('选择账本成员', 'Select ledger member')}
        value={people.includes(value) ? value : ''}
        onChange={(e) => choose(e.target.value)}
        required
      >
        <option value="" disabled>
          {people.length
            ? tr('选择对应的账本成员', 'Select a ledger member')
            : tr('请先新增成员', 'Add a person first')}
        </option>
        {people.map((key) => (
          <option key={key} value={key}>
            {member(key).name}
          </option>
        ))}
      </select>
      <button type="button" className="btn" onClick={() => addPerson(id)}>
        <Plus />
        {tr('新增', 'Add')}
      </button>
    </div>
  )

  const invitation = (inv: InviteInfo) => {
    const saved = canShow(inv)
    return (
      <div key={inv.id} className="team-person">
        {inv.memberId ? (
          <Avatar id={inv.memberId} size={36} />
        ) : (
          <div className="team-icon">
            <UsersRound size={19} />
          </div>
        )}
        <div className="team-body">
          <strong>{inv.memberId ? member(inv.memberId).name : tr('聚餐码', 'Group code')}</strong>
          {inv.email && <small>{inv.email}</small>}
          <small>
            {tr('有效期至 ', 'Expires ')}
            {date(inv.expires, lang)}
          </small>
        </div>
        {saved && (
          <IconButton
            label={tr('查看二维码', 'View QR code')}
            disabled={busy}
            onClick={() => openCode(inv)}
          >
            <QrCode size={20} />
          </IconButton>
        )}
        <button
          type="button"
          className="text-btn neg"
          disabled={busy}
          onClick={() => action('revoke', inv.id)}
        >
          {tr('撤销', 'Revoke')}
        </button>
      </div>
    )
  }

  return (
    <Sheet title={tr('邀请与权限', 'Invitations & access')} busy={busy} className="team-sheet">
      <div className="team-panel">
        <Segmented<View>
          label={tr('邀请管理', 'Access management')}
          value={view}
          onChange={activate}
          options={[
            ['invite', tr('邀请好友', 'Invite')],
            [
              'requests',
              <>
                {tr('加入申请', 'Requests')}
                {pending.length > 0 && <b className="team-count">{pending.length}</b>}
              </>,
            ],
            ['people', tr('已加入', 'Joined') + (details ? ' ' + details.accounts.length : '')],
          ]}
        />
        <InlineError error={error || fetchError} />
        {!details ? (
          <div className="center">
            {fetchError ? (
              <button className="btn" onClick={() => void refresh()}>
                <RefreshCw />
                {tr('重试', 'Retry')}
              </button>
            ) : (
              <Spinner />
            )}
          </div>
        ) : view === 'invite' ? (
          secret ? (
            <InviteCard
              key={secret.id}
              secret={secret}
              busy={busy}
              revoke={() => action('revoke', secret.id)}
              back={() => setSecret(undefined)}
            />
          ) : (
            <>
              <form
                className="invite-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void issue()
                }}
              >
                <div className="team-options">
                  <button
                    type="button"
                    aria-pressed={group}
                    onClick={() => {
                      setGroup(true)
                      setError('')
                    }}
                  >
                    <UsersRound size={21} />
                    <strong>{tr('聚餐码', 'Group code')}</strong>
                    <small>{tr('多人扫码，逐一批准', 'Approve each guest')}</small>
                  </button>
                  <button
                    type="button"
                    aria-pressed={!group}
                    onClick={() => {
                      setGroup(false)
                      if (hours === 168) setHours(24)
                      setError('')
                    }}
                  >
                    <UserRoundPlus size={21} />
                    <strong>{tr('专属码', 'Personal code')}</strong>
                    <small>{tr('指定成员，单次有效', 'One person, single use')}</small>
                  </button>
                </div>
                {group ? (
                  <p>
                    {tr(
                      '朋友扫码后，用自己的 ChatGPT 账号登录并填写昵称。你在「加入申请」里确认对方是谁，再开放账本。',
                      'Friends sign in with ChatGPT and enter a nickname. Match each person to their ledger profile under Requests.',
                    )}
                  </p>
                ) : (
                  <>
                    {picker(person, setPerson)}
                    <label className="field">
                      <span>
                        {tr('限定 ChatGPT 账号邮箱（可选）', 'Restrict to a ChatGPT email (optional)')}
                      </span>
                      <input
                        type="email"
                        autoComplete="off"
                        autoCapitalize="off"
                        maxLength={254}
                        placeholder="name@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </label>
                    <p>
                      {tr(
                        '对方确认后即可查看全部账目和图片。未限定邮箱时，首个接受邀请的人就能加入，请勿发到群里。',
                        'The recipient can see all entries and photos. If no email is specified, the first account to accept joins. Share privately.',
                      )}
                    </p>
                  </>
                )}
                <label className="team-expiry">
                  <span>
                    {existing ? tr('新邀请有效期', 'New code lifetime') : tr('邀请有效期', 'Expires in')}
                  </span>
                  <select value={hours} onChange={(e) => setHours(+e.target.value)}>
                    <option value="2">{tr('2 小时', '2 hours')}</option>
                    <option value="24">{tr('24 小时', '24 hours')}</option>
                    <option value="72">{tr('3 天', '3 days')}</option>
                    {group && <option value="168">{tr('7 天', '7 days')}</option>}
                  </select>
                </label>
                {hasCode && (
                  <button
                    className="btn primary wide"
                    type="button"
                    disabled={busy}
                    onClick={() => openCode(existing)}
                  >
                    <QrCode />
                    {tr('显示当前二维码', 'Show current code')}
                  </button>
                )}
                <button
                  type="submit"
                  className={'btn wide ' + (hasCode ? '' : 'primary')}
                  disabled={busy || (!group && !people.includes(person))}
                >
                  {busy ? (
                    <Spinner />
                  ) : existing && target === existing.memberId ? (
                    <RefreshCw />
                  ) : (
                    <QrCode />
                  )}
                  {existing && target === existing.memberId
                    ? tr('重新生成二维码', 'Replace QR code')
                    : tr('生成邀请二维码', 'Generate invite QR')}
                </button>
              </form>
              {invites.length > 0 && (
                <section className="team-list">
                  <h3>
                    <Link2 size={18} />
                    {tr('有效邀请', 'Active invitations')}
                  </h3>
                  {invites.map(invitation)}
                  {invites.some((i) => !canShow(i)) && (
                    <p className="team-fine">
                      {tr(
                        '旧二维码仍有效。若未保存，可重新生成并替换旧码。',
                        'Earlier codes still work. Generate a replacement if you did not save one.',
                      )}
                    </p>
                  )}
                </section>
              )}
            </>
          )
        ) : view === 'requests' ? (
          <>
            <div className="spread">
              <strong>{tr('等待你确认', 'Awaiting your approval')}</strong>
              <IconButton
                label={tr('刷新申请', 'Refresh requests')}
                disabled={refreshing}
                onClick={() => void refresh()}
              >
                {refreshing ? <Spinner /> : <RefreshCw size={17} />}
              </IconButton>
            </div>
            {pending.length === 0 ? (
              <div className="team-empty">
                <div className="team-icon">
                  <UserCheck />
                </div>
                <strong>{tr('暂时没有新申请', 'No new requests')}</strong>
                <p>
                  {tr(
                    '用聚餐码邀请朋友后，新申请会自动显示在这里。',
                    'New requests appear here after a friend scans a group code.',
                  )}
                </p>
                <button className="btn soft" onClick={() => activate('invite')}>
                  <QrCode />
                  {tr('邀请好友', 'Invite friends')}
                </button>
              </div>
            ) : (
              <>
                <p className="team-description">
                  {tr(
                    '请先核对邮箱。昵称由申请人填写，批准后对方可以查看全部账目、照片和收款码。',
                    'Check the email first. Guests choose their own nickname and can see every entry and photo once approved.',
                  )}
                </p>
                {pending.map((item) => (
                  <article className="team-request" key={item.id}>
                    <div className="team-person">
                      <div className="team-icon">
                        <UserRoundPlus size={19} />
                      </div>
                      <div className="team-body">
                        <strong>{item.name}</strong>
                        <small>{item.email}</small>
                      </div>
                    </div>
                    {picker(
                      selected[item.id] ?? '',
                      (value) => setSelected((old) => ({ ...old, [item.id]: value })),
                      item.id,
                    )}
                    <div className="spread">
                      <button
                        className="text-btn neg"
                        disabled={busy}
                        onClick={() => action('deny', item.id)}
                      >
                        {tr('拒绝', 'Decline')}
                      </button>
                      <button
                        className="btn primary"
                        disabled={busy || !people.includes(selected[item.id])}
                        onClick={() => action('approve', item.id, selected[item.id])}
                      >
                        <Check />
                        {tr('同意加入', 'Approve')}
                      </button>
                    </div>
                  </article>
                ))}
              </>
            )}
          </>
        ) : (
          <>
            <Account />
            <section className="team-list">
              <h3>
                <ShieldCheck size={17} />
                {tr('已授权的朋友', 'Authorized friends')}
              </h3>
              {details.accounts
                .filter((a) => a.role === 'member')
                .map((a) => (
                  <div className="team-person" key={a.id}>
                    <Avatar id={a.memberId} size={37} />
                    <div className="team-body">
                      <strong>{member(a.memberId).name}</strong>
                      <small>{a.email}</small>
                    </div>
                    <button
                      className="text-btn neg"
                      disabled={busy}
                      onClick={() => action('remove', a.id)}
                    >
                      {tr('移除', 'Remove')}
                    </button>
                  </div>
                ))}
              <p className="team-fine">
                {tr(
                  '朋友可以记消费和还款，只能编辑或删除自己新增的账目。移除权限会保留原账目和余额。',
                  'Friends can add expenses and payments and edit only their own entries. Removing access preserves all entries and balances.',
                )}
              </p>
              <button className="btn wide" onClick={() => activate('invite')}>
                <UserRoundPlus />
                {tr('邀请好友', 'Invite friends')}
              </button>
            </section>
          </>
        )}
      </div>
    </Sheet>
  )
}
