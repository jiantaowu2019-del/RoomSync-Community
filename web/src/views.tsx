import type { FormEvent, ReactNode } from 'react'
import { kinds, type Activity, type Change, type Draft, type Member } from './api'

const dateLabel = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
export const time = (value: string) => dateLabel.format(new Date(value))
export const isClosed = (item: Activity) => item.cancelled || item.started || Date.parse(item.starts) <= Date.now()
export const spots = (item: Activity) => item.capacity - item.active_count
export const labels = { starts: '开始时间', place: '集合地点' }

export function Button({ children, onClick, style = '', disabled = false, type = 'button' }: {
  children: ReactNode; onClick?: () => void; style?: string; disabled?: boolean; type?: 'button' | 'submit'
}) {
  return <button className={'rs-button ' + style} type={type} disabled={disabled} onClick={onClick}>{children}</button>
}

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="rs-heading"><div><h1>{title}</h1>{children && <p className="rs-muted">{children}</p>}</div></div>
}

export function Chip({ item, member }: { item: Activity; member: Member }) {
  const host = item.organizer_id === member.id
  let label = `还剩 ${spots(item)} 席`
  let tone = 'open'
  if (item.cancelled) [label, tone] = ['已取消活动', 'cancelled']
  else if (isClosed(item)) [label, tone] = ['报名已结束', 'closed']
  else if (item.registration === 'joined') [label, tone] = ['已报名', 'joined']
  else if (host) label = spots(item) ? '我发起的' : '我发起的 · 已满员'
  else if (!spots(item)) [label, tone] = ['已满员', 'full']
  else if (item.registration === 'withdrawn') [label, tone] = ['已取消报名', 'cancelled']
  return <span className="rs-chip" data-tone={tone}>{label}</span>
}

export function Filter<T extends string>({ group, choices, value, onSelect }: {
  group: string; choices: readonly T[]; value: T; onSelect: (value: T) => void
}) {
  return <div className="rs-filters" role="group" aria-label={group}>
    {choices.map(choice => <button key={choice} type="button" className="rs-button"
      aria-pressed={choice === value} onClick={() => onSelect(choice)}>{choice}</button>)}
  </div>
}

export function Cards({ items, member, open, changed, empty }: {
  items: Activity[]; member: Member; open: (id: string) => void; changed: Set<string>; empty: string
}) {
  if (!items.length) return <p className="rs-panel rs-empty">{empty}</p>
  return <div className="rs-grid">{items.map(item =>
    <button className="rs-card" key={item.id} type="button" onClick={() => open(item.id)}>
      <span className="rs-cover" data-kind={item.kind}>{item.kind}</span>
      <span className="rs-card-text">
        <span className="rs-card-title">{item.title}</span>
        <span className="rs-card-meta">{time(item.starts)} · {item.place}</span>
        <span className="rs-badges"><Chip item={item} member={member} />
          {!isClosed(item) && <span className="rs-card-meta">剩余 {spots(item)} 席</span>}
          {item.registration === 'withdrawn' && <span className="rs-card-meta">曾取消报名</span>}
          {changed.has(item.id) && <span className="rs-chip" data-tone="open">安排有变更</span>}
        </span>
      </span>
    </button>
  )}</div>
}

export function Hero({ item, member, open }: { item: Activity; member: Member; open: () => void }) {
  return <article className="rs-hero">
    <div className="rs-hero-content"><span className="rs-eyebrow">{item.kind}</span>
      <h2>{item.title}</h2><p>{time(item.starts)} · {item.place}</p>
      <div className="rs-hero-bottom"><Button style="rs-primary" onClick={open}>查看活动 →</Button>
        <Chip item={item} member={member} /><span className="rs-card-meta">剩余 {spots(item)} 席</span>
      </div>
    </div>
    <div className="rs-court" aria-hidden="true"><span className="rs-shuttle" /></div>
  </article>
}

export function ActivityHeader({ item, organizer, preview = false }: {
  item: Draft; organizer: string; preview?: boolean
}) {
  return <div className="rs-detail-hero"><span className="rs-eyebrow">{item.kind}</span>
    {preview ? <h2>{item.title}</h2> : <h1>{item.title}</h1>}<p className="rs-muted">{organizer} 发起</p>
  </div>
}

export function Facts({ item, availability }: { item: Draft; availability: string }) {
  return <section className="rs-panel" aria-label="活动时间、地点及名额"><dl className="rs-info">
    <div><dt>时间</dt><dd>{time(item.starts)}</dd></div>
    <div><dt>地点</dt><dd>{item.place}</dd></div>
    <div><dt>名额</dt><dd>{availability}</dd></div>
  </dl></section>
}

export function Description({ note }: { note: string }) {
  return <section className="rs-panel rs-description"><h2>活动说明</h2><p>{note || '发起者暂无补充说明。'}</p></section>
}

export function Changes({ changes }: { changes: Change[] }) {
  return <dl className="rs-change-list">{changes.map(({ field, before, after }) => <div key={field}>
    <dt>{labels[field]}</dt><dd>
      <div><small>原安排</small><span>{field === 'starts' ? time(before) : before}</span></div>
      <div><small>新安排</small><strong>{field === 'starts' ? time(after) : after}</strong></div>
    </dd>
  </div>)}</dl>
}

export type FormDraft = Omit<Draft, 'capacity'> & { capacity: string }
export const toLocalInput = (value: string) => {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
export const blankDraft: FormDraft = { title: '', kind: '运动', starts: '', place: '', capacity: '', note: '' }

export function ActivityForm({ form, setForm, activity, busy, submit, back }: {
  form: FormDraft; setForm: (draft: FormDraft) => void; activity: Activity | null;
  busy: boolean; submit: (draft: Draft) => void; back: () => void
}) {
  const locked = !!activity?.active_count
  const set = <K extends keyof FormDraft>(key: K, value: FormDraft[K]) => setForm({ ...form, [key]: value })
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = event.currentTarget
    const title = target.elements.namedItem('title') as HTMLInputElement
    const place = target.elements.namedItem('place') as HTMLInputElement
    const starts = target.elements.namedItem('starts') as HTMLInputElement
    title.setCustomValidity(form.title.trim() ? '' : '请输入活动名称。')
    place.setCustomValidity(form.place.trim() ? '' : '请输入公共集合地点。')
    const keepTime = activity && toLocalInput(activity.starts) === form.starts
    const parsed = keepTime ? new Date(activity.starts) : new Date(form.starts)
    starts.setCustomValidity(parsed.getTime() > Date.now() ? '' : '请选择未来的开始时间。')
    for (const input of target.querySelectorAll<HTMLInputElement>('input[required]')) {
      if (input.validity.valueMissing) input.setCustomValidity(`请填写${input.labels?.[0]?.firstChild?.textContent?.trim() ?? '此字段'}。`)
    }
    if (!target.reportValidity()) return
    submit({ ...form, title: form.title.trim(), place: form.place.trim(), starts: parsed.toISOString(),
      capacity: Number(form.capacity), note: form.note.trim() })
  }
  return <>
    <Heading title={activity ? '编辑活动' : '发布活动'}>
      {locked ? '时间或地点变更前，你可以先核对安排并确认通知对象。'
        : activity ? '保存后，活动详情会显示最新安排。' : '发布后，社区成员可查看活动并直接报名。'}
    </Heading>
    <form className="rs-panel rs-form" onSubmit={handleSubmit} noValidate autoComplete="off"
      onInput={event => (event.target as HTMLInputElement).setCustomValidity('')}>
      <label className="rs-field rs-wide">活动名称
        <input name="title" required readOnly={locked} maxLength={55} placeholder="如：周六下午羽毛球"
          value={form.title} onChange={e => set('title', e.target.value)} />
      </label>
      <label className="rs-field">活动类型
        <select name="kind" disabled={locked} value={form.kind} onChange={e => set('kind', e.target.value as FormDraft['kind'])}>
          {kinds.map(kind => <option key={kind}>{kind}</option>)}
        </select>
      </label>
      <label className="rs-field">开始时间
        <input type="datetime-local" name="starts" required value={form.starts} onChange={e => set('starts', e.target.value)} />
      </label>
      <label className="rs-field">公共集合地点
        <input name="place" required maxLength={100} placeholder="如：北区体育馆 2 号场"
          value={form.place} onChange={e => set('place', e.target.value)} />
      </label>
      <label className="rs-field">开放报名名额
        <input type="number" name="capacity" required readOnly={locked} min={1} max={99} step={1}
          value={form.capacity} onChange={e => set('capacity', e.target.value)} />
        <small>填写可供其他成员报名的人数。</small>
      </label>
      <label className="rs-field rs-wide">活动说明
        <textarea name="note" maxLength={600} placeholder="可填写活动安排、需要携带的物品"
          value={form.note} onChange={e => set('note', e.target.value)} />
      </label>
      <div className="rs-actions rs-wide">
        <Button type="submit" style="rs-primary" disabled={busy}>{locked ? '检查更改' : activity ? '保存更改' : '预览活动'}</Button>
        <Button disabled={busy} onClick={back}>返回</Button>
      </div>
    </form>
  </>
}
