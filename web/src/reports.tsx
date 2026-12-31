import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message, request } from './api'
import { Button, Heading, time } from './views'
import { VenueEvidence } from './guideMap'

const reasonLabels = { spam: 'Spam', harassment: 'Harassment', unsafe: 'Unsafe content', other: 'Other',
  wrong_location: 'Wrong location', non_public: 'Venue is not open to the public', misleading: 'Misleading venue information' }
type Reason = keyof typeof reasonLabels
type Target = { post_id: string | null; reply_id: number | null; venue_id: string | null; note_id: number | null }
type Report = Target & {
  id: number; reason: Reason; note: string; status: 'submitted' | 'reviewed'; created_at: string; reviewed_at: string | null
  post_kind: 'general' | 'question' | 'skill' | null
}
type Decision = 'dismiss' | 'hide' | 'restore'
const actionLabels: Record<Decision, string> = { dismiss: 'Close without action', hide: 'Hide content', restore: 'Restore content' }
type HistoryEntry = { id: number; action: Decision; reason: string; actor: string; created_at: string }
type ReportGroup = Target & {
  post_kind: Report['post_kind']; teach: string | null; learn: string | null
  body: string | null; post_body: string | null; withdrawn: boolean; hidden: boolean; pending: number; author: string
  venue_name: string | null; venue_address: string | null; venue_county: string | null; evidence_url: string | null
  visit_date: string | null
  reports: Array<Omit<Report, keyof Target | 'reviewed_at' | 'post_kind'> & { reporter: string; username: string }>
  decisions: HistoryEntry[]
}

type DisplayTarget = Target & { post_kind: Report['post_kind'] }
const targetLabel = (target: DisplayTarget) => target.venue_id ? target.note_id ? 'Venue note' : 'Venue'
  : target.post_kind === 'skill' ? 'Skill listing' : target.reply_id === null ? 'Local post' : 'Local reply'
const targetLink = (target: DisplayTarget) => target.venue_id ? '#/guide/' + target.venue_id
  : target.post_kind === 'skill' ? '#/skills/' + target.post_id
    : (target.post_kind === 'question' ? '#/help/' : '#/posts/') + target.post_id + (target.reply_id ? '/reply-' + target.reply_id : '')
const targetKey = (target: Target) => target.venue_id ? 'guide/' + target.venue_id + '/' + (target.note_id ?? 'venue')
  : target.post_id + '/' + (target.reply_id ?? 'post')
const statusLabel = (status: Report['status']) => status === 'reviewed' ? 'Reviewed' : 'Submitted'

export function ReportControl({ postId = null, replyId = null, venueId = null, noteId = null, label: targetName }: {
  postId?: string | null; replyId?: number | null; venueId?: string | null; noteId?: number | null; label?: string
}) {
  const [open, setOpen] = useState(false)
  const [receipt, setReceipt] = useState<Report>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const reason = useRef<HTMLSelectElement>(null)
  const confirmation = useRef<HTMLDivElement>(null)
  const label = targetName ?? (venueId ? noteId ? 'Report this note' : 'Report this place' : replyId === null ? 'Report post' : 'Report reply')
  const reasons: Reason[] = ['spam', 'harassment', 'unsafe', 'other']
  if (venueId) reasons.unshift(...(noteId ? ['misleading'] as const : ['wrong_location', 'non_public'] as const))

  useEffect(() => { if (open) reason.current?.focus() }, [open])
  useEffect(() => { if (receipt) confirmation.current?.focus() }, [receipt])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    const form = new FormData(event.currentTarget)
    try {
      setReceipt(await request<Report>('reports', 'POST', {
        post_id: postId, reply_id: replyId, venue_id: venueId, note_id: noteId,
        reason: form.get('reason'), note: form.get('note'),
      }))
      setOpen(false)
    } catch (failure) { setError(message(failure)) }
    finally { pending.current = false; setBusy(false) }
  }

  if (receipt) return <div ref={confirmation} tabIndex={-1} className="rs-report-receipt">
    <p role="status">{receipt.status === 'submitted' ? 'Report submitted.' : 'This report has been reviewed.'}</p>
    <a className="rs-button" href="#/reports">View my reports</a>
  </div>
  return <>
    {!open && <button className="rs-button" type="button" ref={trigger} onClick={() => setOpen(true)}>
      {label}
    </button>}
    {open && <form className="rs-report-form rs-panel" aria-label={label}
      onSubmit={submit}>
      <label className="rs-field">Reason
        <select ref={reason} name="reason" defaultValue="" required>
          <option value="" disabled>Choose a reason</option>
          {reasons.map(key => <option value={key} key={key}>{reasonLabels[key]}</option>)}
        </select>
      </label>
      <label className="rs-field">Note (optional)
        <textarea name="note" maxLength={300} rows={3} />
      </label>
      {error && <p className="rs-error" role="alert">{error}</p>}
      <div className="rs-actions">
        <Button type="submit" style="rs-primary" disabled={busy}>Submit report</Button>
        <Button disabled={busy} onClick={() => {
          setError('')
          setOpen(false)
          requestAnimationFrame(() => trigger.current?.focus())
        }}>Cancel</Button>
      </div>
    </form>}
  </>
}

export function MyReports() {
  const [data, setData] = useState<{ reports: Report[]; can_review: boolean }>()
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    request<{ reports: Report[]; can_review: boolean }>('reports').then(result => { if (live) setData(result) },
      failure => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [refresh])

  return <>
    <Heading title="My Reports" />
    {error && <div className="rs-error rs-feedback" role="alert">{error}
      <Button onClick={() => setRefresh(value => value + 1)}>Retry reports</Button></div>}
    {!data && !error && <p role="status">Loading reports…</p>}
    {data?.can_review && <div className="rs-report-nav rs-actions">
      <a className="rs-button" href="#/reports/queue">Review queue</a>
      <a className="rs-button" href="#/reports/venues">Venue submissions</a>
    </div>}
    {data && (data.reports.length ? <ul className="rs-report-list">{data.reports.map(report => <li key={report.id} className="rs-panel rs-report-card">
      <div className="rs-friend-row"><h2>{targetLabel(report)}</h2>
        <span className="rs-chip" data-tone={report.status === 'reviewed' ? 'joined' : 'open'}>{statusLabel(report.status)}</span>
      </div>
      <p>{reasonLabels[report.reason]} · {time(report.created_at)}</p>
      {report.note && <p className="rs-member-text" dir="auto">{report.note}</p>}
      {report.reviewed_at && <p className="rs-muted">Reviewed {time(report.reviewed_at)}</p>}
      <a className="rs-button" href={targetLink(report)}>{report.venue_id ? 'Open venue'
        : report.post_kind === 'skill' ? 'Open listing' : 'Open original thread'}</a>
    </li>)}</ul> : <p className="rs-panel rs-empty">You haven't submitted any reports.</p>)}
  </>
}

function ReviewItem({ item, onDecision }: { item: ReportGroup; onDecision: () => void }) {
  const actions: Decision[] = item.hidden ? ['restore'] : item.pending ? item.withdrawn ? ['dismiss'] : ['dismiss', 'hide'] : []
  const [action, setAction] = useState<Decision | ''>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)

  async function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || !action) return
    const form = event.currentTarget
    const data = new FormData(form)
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await request('moderation/decisions', 'POST', {
        post_id: item.post_id, reply_id: item.reply_id, venue_id: item.venue_id, note_id: item.note_id,
        action, reason: data.get('reason'),
      })
      setAction('')
      form.reset()
      onDecision()
    } catch (failure) { setError(message(failure)) }
    finally { pending.current = false; setBusy(false) }
  }

  return <article className="rs-panel rs-report-card" aria-label={targetLabel(item) + ' by ' + item.author}>
    <div className="rs-friend-row">
      <h2>{targetLabel(item)} by {item.author}</h2>
      <span className="rs-chip" data-tone={item.pending ? 'open' : 'joined'}>
        {item.pending ? item.pending + ' pending' : 'Reviewed'}
      </span>
    </div>
    <p className="rs-muted">{item.withdrawn ? 'Withdrawn by author' : item.hidden ? 'Hidden' : 'Visible'}</p>
    {item.venue_name && <VenueEvidence name={item.venue_name} address={item.venue_address}
      county={item.venue_county ?? ''} evidence={item.evidence_url} />}
    {item.visit_date && <p className="rs-muted">Visit date <time dateTime={item.visit_date}>{item.visit_date}</time></p>}
    {item.body && <blockquote className="rs-member-text rs-review-excerpt" dir="auto">{item.body}</blockquote>}
    {item.teach !== null && item.learn !== null && <dl className="rs-skill-fields">
      <div><dt>I can teach</dt><dd className="rs-member-text" dir="auto">{item.teach}</dd></div>
      <div><dt>I want to learn</dt><dd className="rs-member-text" dir="auto">{item.learn}</dd></div>
    </dl>}
    {item.post_body && <details><summary>Parent post</summary>
      <blockquote className="rs-member-text rs-review-excerpt" dir="auto">{item.post_body}</blockquote></details>}
    <a className="rs-button" href={targetLink(item)}>{item.venue_id ? 'Open venue'
      : item.post_kind === 'skill' ? 'Open listing' : 'Open public thread'}</a>
    <h3>Reports</h3>
    <ul className="rs-friends-list">{item.reports.map(report => <li key={report.id}>
      <p><strong>{report.reporter}</strong> (@{report.username}) · {reasonLabels[report.reason]} · {statusLabel(report.status)}</p>
      {report.note && <p className="rs-member-text" dir="auto">{report.note}</p>}
    </li>)}</ul>
    {actions.length > 0 && <form className="rs-report-form" onSubmit={decide}>
      <label className="rs-field">Decision
        <select required value={actions.includes(action as Decision) ? action : ''} onChange={event => setAction(event.target.value as Decision | '')}>
          <option value="" disabled>Choose a decision</option>
          {actions.map(choice => <option key={choice} value={choice}>{actionLabels[choice]}</option>)}
        </select>
      </label>
      <label className="rs-field">Decision reason
        <textarea name="reason" maxLength={300} rows={3} required />
      </label>
      {error && <p className="rs-error" role="alert">{error}</p>}
      <div><Button type="submit" style="rs-primary" disabled={busy}>Record decision</Button></div>
    </form>}
    {!!item.decisions.length && <details open><summary>Decision history</summary>
      <ol className="rs-friends-list rs-decision-list">{item.decisions.map(entry => <li key={entry.id}>
        <p><strong>{actionLabels[entry.action]}</strong> · {entry.actor} · {time(entry.created_at)}</p>
        <p className="rs-member-text" dir="auto">{entry.reason}</p>
      </li>)}</ol>
    </details>}
  </article>
}

export function ReviewQueue() {
  const [items, setItems] = useState<ReportGroup[]>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    request<ReportGroup[]>('moderation/reports').then(result => { if (live) setItems(result) }, failure => {
      if (live) { setItems(undefined); setError(message(failure)) }
    })
    return () => { live = false }
  }, [refresh])

  return <>
    <a className="rs-button rs-back" href="#/reports">← Back to My Reports</a>
    <Heading title="Review queue" />
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {error && <div className="rs-error rs-feedback" role="alert">{error}
      <Button onClick={() => setRefresh(value => value + 1)}>Retry queue</Button></div>}
    {!items && !error && <p role="status">Loading review queue…</p>}
    {items && (items.length ? <div className="rs-report-list">{items.map(item => <ReviewItem key={targetKey(item)}
      item={item} onDecision={() => { setNotice('Decision recorded.'); setRefresh(value => value + 1) }} />)}</div>
      : <p className="rs-panel rs-empty">No reports to review.</p>)}
  </>
}
