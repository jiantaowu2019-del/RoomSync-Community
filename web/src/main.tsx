import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Bell, CalendarDays, Compass } from 'lucide-react'
import { ApiError, kinds, request, type Activity, type Draft, type EditResult, type Member, type Review, type Update } from './api'
import { ActivityForm, ActivityHeader, blankDraft, Button, Cards, Changes, Chip, Description, Facts, Filter,
  Heading, Hero, isClosed, labels, spots, time, toLocalInput, type FormDraft } from './views'
import './prototype.css'
import './site.css'

const nav = [
  { key: 'discover', label: '发现活动', Icon: Compass },
  { key: 'mine', label: '我的活动', Icon: CalendarDays },
  { key: 'updates', label: '活动通知', Icon: Bell },
] as const
type Section = typeof nav[number]['key']
const tabs = ['我参加的', '我发起的'] as const
const categories = ['全部', ...kinds] as const
const message = (error: unknown) => error instanceof ApiError ? error.message : '无法连接本地服务，请重试。'
const readRoute = () => {
  const [section, id] = window.location.hash.replace(/^#\/?/, '').split('/')
  const page: Section = section === 'mine' || section === 'updates' ? section : 'discover'
  return { page, id: /^[a-z0-9]+$/.test(id ?? '') ? id : '' }
}

function Brand({ mobile = false }: { mobile?: boolean }) {
  return <div className={mobile ? 'rs-mobile-brand' : 'rs-brand'}>
    <span className="rs-mark" aria-hidden="true">R</span><span>RoomSync<small>活动社区</small></span>
  </div>
}

function Login({ onLogin }: { onLogin: (member: Member) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      onLogin(await request<Member>('session', 'POST', { account: form.get('account'), password: form.get('password') }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  return <main className="rs-main rs-login">
    <div className="rs-login-brand"><span className="rs-mark" aria-hidden="true">R</span>RoomSync 活动社区</div>
    <Heading title="登录体验账号" />
    <form className="rs-panel rs-form" onSubmit={submit}>
      <label className="rs-field rs-wide">体验账号
        <select name="account" defaultValue="casey">
          <option value="casey">Casey</option><option value="zhou">小周</option>
        </select>
      </label>
      <label className="rs-field rs-wide">体验密码<input name="password" type="password" autoComplete="current-password" required /></label>
      {error && <p className="rs-error rs-wide" role="alert">{error}</p>}
      <div className="rs-wide"><Button type="submit" style="rs-primary" disabled={busy}>登录</Button></div>
    </form>
  </main>
}

function App() {
  const [member, setMember] = useState<Member | null>()
  const [error, setError] = useState('')
  const load = () => {
    setError('')
    request<Member>('session').then(setMember, error => {
      if (error instanceof ApiError && error.status === 401) setMember(null)
      else setError(message(error))
    })
  }
  useEffect(load, [])
  if (member === undefined) return <main className="rs-main">
    {error ? <><p role="alert">{error}</p><Button onClick={load}>重试</Button></> : <p role="status">正在连接本地社区…</p>}
  </main>
  return member ? <Community member={member} onLogout={() => setMember(null)} /> : <Login onLogin={setMember} />
}

function Community({ member, onLogout }: { member: Member; onLogout: () => void }) {
  const [route, setRoute] = useState(readRoute)
  const [category, setCategory] = useState<typeof categories[number]>('全部')
  const [tab, setTab] = useState<typeof tabs[number]>('我参加的')
  const [mode, setMode] = useState<'browse' | 'form' | 'preview' | 'review'>('browse')
  const [activity, setActivity] = useState<Activity | null>(null)
  const [list, setList] = useState<{ key: string; items: Activity[] }>()
  const [updates, setUpdates] = useState<Update[]>([])
  const [openUpdate, setOpenUpdate] = useState<number>()
  const [form, setForm] = useState<FormDraft>(blankDraft)
  const [editTarget, setEditTarget] = useState<Activity | null>(null)
  const [draft, setDraft] = useState<Draft>()
  const [key, setKey] = useState('')
  const [review, setReview] = useState<Review>()
  const [confirmation, setConfirmation] = useState<'event' | 'registration'>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const main = useRef<HTMLElement>(null)
  const pollingVersion = useRef(0)
  const pendingAction = useRef(false)

  function move(page: Section, id = '') {
    setRoute({ page, id })
    const hash = '#/' + page + (id ? '/' + id : '')
    if (location.hash !== hash) history.pushState(null, '', hash)
    setMode('browse')
    setConfirmation(undefined)
    setNotice('')
    setError('')
    setRefresh(value => value + 1)
    focusPage()
  }

  function focusPage() {
    requestAnimationFrame(() => {
      main.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    })
  }

  useEffect(() => {
    const back = () => {
      setRoute(readRoute())
      setMode('browse')
      setError('')
      setNotice('')
      setConfirmation(undefined)
      focusPage()
    }
    window.addEventListener('hashchange', back)
    return () => window.removeEventListener('hashchange', back)
  }, [])

  const listKey = route.page === 'mine'
    ? 'activities?view=' + (tab === '我发起的' ? 'hosted' : 'joined')
    : 'activities?view=discover' + (category === '全部' ? '' : '&kind=' + encodeURIComponent(category))
  useEffect(() => {
    if (mode !== 'browse' || (!route.id && route.page === 'updates')) return
    let live = true
    const path = route.id ? 'activities/' + route.id : listKey
    request<Activity | Activity[]>(path).then(data => {
      if (!live) return
      if (Array.isArray(data)) setList({ key: listKey, items: data })
      else setActivity(data)
    }, err => { if (live) setError(message(err)) })
    return () => { live = false }
  }, [route.page, route.id, listKey, mode, refresh])

  useEffect(() => {
    let live = true
    const load = async () => {
      const version = ++pollingVersion.current
      try {
        const next = await request<Update[]>('updates')
        if (live && version === pollingVersion.current) setUpdates(next)
      } catch (err) {
        if (live && version === pollingVersion.current && route.page === 'updates') setError(message(err))
      }
    }
    void load()
    const interval = window.setInterval(load, 8000)
    window.addEventListener('focus', load)
    return () => {
      live = false
      window.clearInterval(interval)
      window.removeEventListener('focus', load)
    }
  }, [route.page, refresh])

  async function action(run: () => Promise<void>) {
    if (pendingAction.current) return
    pendingAction.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await run() }
    catch (error) { setError(message(error)) }
    finally {
      pendingAction.current = false
      setBusy(false)
    }
  }

  function startForm(target: Activity | null) {
    setEditTarget(target)
    setForm(target ? { title: target.title, kind: target.kind, starts: toLocalInput(target.starts),
      place: target.place, capacity: String(target.capacity), note: target.note } : blankDraft)
    setKey(crypto.randomUUID())
    setError('')
    setNotice('')
    setConfirmation(undefined)
    setMode('form')
    focusPage()
  }

  function submit(draft: Draft) {
    setDraft(draft)
    if (editTarget) void applyEdit(editTarget, draft, false)
    else {
      setError('')
      setMode('preview')
      focusPage()
    }
  }

  function applyEdit(target: Activity, data: Draft, confirm: boolean) {
    return action(async () => {
      const result = await request<EditResult>('activities/' + target.id, 'PATCH',
        { ...data, revision: target.revision, confirm })
      if ('review' in result) {
        setReview(result.review)
        setMode('review')
      } else {
        setActivity(result.activity)
        setMode('browse')
        setNotice(result.notified ? `活动已更新，已通知 ${result.notified} 位报名成员。` : '活动已更新。')
      }
      focusPage()
    })
  }

  function publish(data: Draft) {
    return action(async () => {
      const result = await request<Activity>('activities', 'POST', { ...data, key })
      setActivity(result)
      setTab('我发起的')
      move('mine', result.id)
      setNotice('活动已发布。')
    })
  }

  function registration(item: Activity, method: 'PUT' | 'DELETE') {
    return action(async () => {
      try {
        setActivity(await request<Activity>('activities/' + item.id + '/registration', method))
        setNotice(method === 'PUT' ? '报名成功。' : '已取消报名，名额已释放。')
        setConfirmation(undefined)
        focusPage()
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setActivity(await request<Activity>('activities/' + item.id))
          setConfirmation(undefined)
        }
        throw err
      }
    })
  }

  function cancel(item: Activity) {
    return action(async () => {
      setActivity(await request<Activity>('activities/' + item.id + '/cancel', 'POST'))
      setConfirmation(undefined)
      setNotice('活动已取消。')
      focusPage()
    })
  }

  async function showUpdate(update: Update, navigate: boolean) {
    if (navigate) move('updates')
    if (openUpdate === update.id && !navigate) {
      setOpenUpdate(undefined)
      return
    }
    setOpenUpdate(update.id)
    if (update.read_at) return
    await action(async () => {
      const { read_at } = await request<{ read_at: string }>('updates/' + update.id + '/read', 'PUT')
      ++pollingVersion.current
      setUpdates(items => items.map(item => item.id === update.id ? { ...item, read_at } : item))
    })
  }

  const active = activity?.id === route.id ? activity : null
  const changed = new Set(updates.filter(item => !item.read_at).map(item => item.activity_id))
  const unreadCount = updates.filter(item => !item.read_at).length
  const items = list?.key === listKey ? list.items : undefined
  const spotlight = route.page === 'discover' && category === '全部' && items?.[0]?.id === 'badminton' ? items[0] : undefined
  const backLabel = nav.find(entry => entry.key === route.page)?.label ?? '发现活动'
  const latest = active && updates.find(update => update.activity_id === active.id)
  const host = active?.organizer_id === member.id
  const joined = active?.registration === 'joined'

  function showMine() {
    setTab('我参加的')
    move('mine')
  }

  function revise() {
    setError('')
    setMode('form')
    focusPage()
  }

  return <div className="rs-shell">
    <header className="rs-top">
      <Brand mobile /><span className="rs-environment">本地体验</span>
      <div className="rs-demo-role"><span>{member.name}</span><Button disabled={busy} onClick={() =>
        void action(async () => { await request('session', 'DELETE'); onLogout() })}>退出</Button></div>
      <Button style="rs-primary" disabled={busy} onClick={() => startForm(null)}>＋ 发布活动</Button>
    </header>
    <aside className="rs-sidebar">
      <Brand />
      <nav className="rs-nav" aria-label="活动导航">
        {nav.map(({ key, label, Icon }) => <button type="button" key={key} disabled={busy}
          aria-current={route.page === key && mode === 'browse' ? 'page' : undefined}
          onClick={() => move(key)}><Icon aria-hidden="true" />{label}
          {key === 'updates' && unreadCount > 0 && <span className="rs-count" aria-label={`${unreadCount} 条未读`}>{unreadCount}</span>}
        </button>)}
      </nav>
      <div className="rs-identity"><span className="rs-avatar" aria-hidden="true">{member.name[0]}</span>
        <span><strong>{member.name}</strong><small>当前体验账号</small></span>
      </div>
    </aside>
    <div className="rs-workspace">
      <main className="rs-main" tabIndex={-1} ref={main}>
        {notice && <p className="rs-notice" role="status">{notice}</p>}
        {error && <div className="rs-error rs-feedback" role="alert">{error}
          {route.id && <Button disabled={busy} onClick={() => move(route.page, route.id)}>重新载入活动</Button>}
          {!route.id && mode === 'browse' && <Button disabled={busy} onClick={() => move(route.page)}>重试</Button>}
        </div>}

        {mode === 'form' && <ActivityForm form={form} setForm={setForm} activity={editTarget} busy={busy}
          submit={submit} back={() => move(route.page, route.id)} />}
        {mode === 'preview' && draft && <>
          <Heading title="发布预览">检查其他成员将看到的时间、地点和报名名额。</Heading>
          <ActivityHeader item={draft} organizer={member.name} preview />
          <div className="rs-detail-grid">
            <Facts item={draft} availability={`对外开放 ${draft.capacity} 席`} />
            <section className="rs-panel rs-join" aria-label="发布操作">
              <Button style="rs-primary" disabled={busy} onClick={() => void publish(draft)}>确认发布</Button>
              <Button disabled={busy} onClick={revise}>返回编辑</Button>
            </section>
          </div>
          <Description note={draft.note} />
        </>}
        {mode === 'review' && draft && review && editTarget && <>
          <Heading title="确认活动变更">{editTarget.title}</Heading>
          <section className="rs-panel rs-change-preview" aria-label="新旧活动安排">
            <Changes changes={review.changes} />
            <p>将向 {review.count} 位已报名成员发送站内通知。现有报名会保留。</p>
            <div className="rs-actions">
              <Button style="rs-primary" disabled={busy} onClick={() => void applyEdit(editTarget, draft, true)}>
                保存并通知 {review.count} 人
              </Button>
              <Button disabled={busy} onClick={revise}>返回编辑</Button>
            </div>
          </section>
        </>}
        {mode === 'browse' && route.id && !active && !error && <p role="status">正在载入活动…</p>}
        {mode === 'browse' && active && <>
          <Button style="rs-back" onClick={() => move(route.page)}>← 返回{backLabel}</Button>
          <ActivityHeader item={active} organizer={active.organizer} />
          <div className="rs-detail-grid">
            <Facts item={active} availability={`${active.active_count} 人已报名${isClosed(active) ? '' : ` · 剩余 ${spots(active)} 席`}`} />
            <section className="rs-panel rs-join" aria-label="活动操作">
              <div><Chip item={active} member={member} /></div>
              {active.cancelled ? <p>{host ? '你已取消这场活动。' : '发起者已取消这场活动。'}</p>
                : isClosed(active) ? <p>活动已开始，报名已停止。</p>
                : host ? <>
                  <Button disabled={busy} onClick={() => startForm(active)}>编辑活动</Button>
                  <Button style="rs-danger" disabled={busy} onClick={() => setConfirmation('event')}>取消活动</Button>
                </> : joined ? <>
                  <Button disabled={busy} onClick={() => setConfirmation('registration')}>取消报名</Button>
                  <Button onClick={showMine}>查看我的活动</Button>
                </> : spots(active) ? <Button style="rs-primary" disabled={busy} onClick={() => void registration(active, 'PUT')}>立即报名</Button>
                  : <Button disabled>已满员</Button>}
              {latest && <Button disabled={busy} onClick={() => void showUpdate(latest, true)}>查看安排变更</Button>}
              {active.last_cancelled_at && <p className="rs-muted">上次取消报名 · {time(active.last_cancelled_at)}</p>}
            </section>
          </div>
          {confirmation && <section className="rs-panel rs-dialog" aria-label="确认取消">
            <h2>{confirmation === 'event' ? '确认取消活动？' : '确认取消报名？'}</h2>
            <p>{confirmation === 'event' ? '活动会从发现页移除，参与者仍能在「我的活动」看到已取消状态。' : '你的名额将释放给其他成员。'}</p>
            <div className="rs-actions">
              <Button style="rs-danger" disabled={busy} onClick={() => void (confirmation === 'event'
                ? cancel(active) : registration(active, 'DELETE'))}>确认取消</Button>
              <Button disabled={busy} onClick={() => setConfirmation(undefined)}>返回</Button>
            </div>
          </section>}
          <Description note={active.note} />
          {host && <section className="rs-panel rs-description">
            <h2>报名名单 · {active.active_count} 人</h2>
            {active.roster?.length ? <ul className="rs-members">{active.roster.map((row, index) =>
              <li key={index}>{row.name}</li>)}</ul> : <p>暂时无人报名。</p>}
          </section>}
        </>}
        {mode === 'browse' && !route.id && route.page === 'discover' && <>
          <Heading title="发现活动">浏览即将开始的社区活动</Heading>
          {spotlight && <Hero item={spotlight} member={member} open={() => move('discover', spotlight.id)} />}
          <div className="rs-section-title"><h2>近期活动</h2><small>按开始时间排序</small></div>
          <Filter group="活动类型" choices={categories} value={category} onSelect={setCategory} />
          {items ? <Cards items={spotlight ? items.slice(1) : items} member={member} changed={changed}
            open={id => move('discover', id)} empty={spotlight ? '暂无其他近期活动。' : '该类型暂时没有近期活动。'} />
            : !error && <p role="status">正在载入活动…</p>}
        </>}
        {mode === 'browse' && !route.id && route.page === 'mine' && <>
          <Heading title="我的活动">查看报名和发起记录</Heading>
          <Filter group="我的活动类型" choices={tabs} value={tab} onSelect={setTab} />
          {items ? <Cards items={items} member={member} changed={changed} open={id => move('mine', id)}
            empty="这里还没有活动记录。" /> : !error && <p role="status">正在载入活动…</p>}
        </>}
        {mode === 'browse' && !route.id && route.page === 'updates' && <>
          <Heading title="活动通知">{member.name}的活动更新</Heading>
          {updates.length ? <ul className="rs-update-list">{updates.map(update => <li key={update.id}>
            <button type="button" className="rs-button rs-update" aria-expanded={openUpdate === update.id}
              aria-controls={`rs-update-${update.id}`} disabled={busy} onClick={() => void showUpdate(update, false)}>
              <span><strong>{update.title}</strong><span className="rs-card-meta">
                {update.changes.map(change => labels[change.field]).join('、')}有变更
              </span></span>
              <span className="rs-chip" data-tone={update.read_at ? undefined : 'open'}>{update.read_at ? '已读' : '未读'}</span>
            </button>
            <section hidden={openUpdate !== update.id} id={`rs-update-${update.id}`}
              className="rs-panel rs-change-preview" aria-label="活动变更详情">
              <Changes changes={update.changes} />
              <div className="rs-actions"><Button style="rs-primary" onClick={() => move('updates', update.activity_id)}>查看活动</Button></div>
            </section>
          </li>)}</ul> : <p className="rs-panel rs-empty">暂时没有活动通知。</p>}
        </>}
      </main>
    </div>
  </div>
}

createRoot(document.getElementById('rs-activity-concept')!).render(<App />)
