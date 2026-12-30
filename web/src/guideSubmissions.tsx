import { useEffect, useState, type FormEvent } from 'react'
import { message, request, type RegionState } from './api'
import { VenueEvidence, VenueMap } from './guideMap'
import { Button, Heading } from './views'

export const guideSports = { badminton: 'Badminton', basketball: 'Basketball', tennis: 'Tennis', pickleball: 'Pickleball' } as const
export const guideSettings = { indoor: 'Indoor', outdoor: 'Outdoor' } as const
const statusLabels = { pending: 'Pending review', returned: 'Returned', approved: 'Approved' } as const
const summaryFields = { description: 'Description', cost: 'Cost', booking: 'Booking', entrance: 'Entrance', facilities: 'Facilities' } as const
const summaryLimits = { description: 280, cost: 120, booking: 120, entrance: 120, facilities: 180 }

type Draft = {
  name: string; county_id: string; neighborhood: string; street_address: string; postal_code: string
  sport: keyof typeof guideSports; setting: keyof typeof guideSettings; evidence_url: string
  description: string; cost: string; booking: string; entrance: string; facilities: string
}
type Submission = Draft & {
  id: string; revision: number; status: keyof typeof statusLabels; county_name: string
  submitter: string; address: string; map_url: string; feedback: string | null; published_venue_id: string | null
}

const createPath = 'local-guide/submissions'
const submissionPrefix = 'submission-'
export const isGuideSubmissionView = (id: string) =>
  id === 'add' || id === 'submissions' || id.startsWith(submissionPrefix)

function SubmissionForm({ current, regions, onSaved, cancel }: {
  current?: Submission; regions: RegionState[]; onSaved: (submission: Submission) => void; cancel: () => void
}) {
  const [name, setName] = useState(current?.name ?? '')
  const [street, setStreet] = useState(current?.street_address ?? '')
  const [neighborhood, setNeighborhood] = useState(current?.neighborhood ?? '')
  const [postal, setPostal] = useState(current?.postal_code ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const counties = regions.find(region => region.id === 'us-ny')?.counties ?? []
  const preview = name.trim() && street.trim() && neighborhood.trim() && /^[0-9]{5}(-[0-9]{4})?$/.test(postal.trim())

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setError('')
    setBusy(true)
    try {
      onSaved(await request<Submission>(current ? createPath + '/' + current.id : createPath,
        current ? 'PUT' : 'POST', current ? { ...fields, revision: current.revision } : fields))
    } catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }

  return <form className="rs-guide-submission-form rs-panel" aria-label="Venue submission" onSubmit={submit}>
    <p className="rs-muted">Submit a sports venue that is open to the public. A reviewer will check the address and evidence before it appears in the guide.</p>
    <label className="rs-field">Venue name<input name="name" value={name} onChange={event => setName(event.target.value)}
      required minLength={3} maxLength={100} /></label>
    <div className="rs-guide-composer-fields">
      <label className="rs-field">Sport<select name="sport" defaultValue={current?.sport ?? 'badminton'}>
        {Object.entries(guideSports).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="rs-field">Setting<select name="setting" defaultValue={current?.setting ?? 'indoor'}>
        {Object.entries(guideSettings).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    <label className="rs-field">County<select name="county_id" required defaultValue={current?.county_id ?? ''}>
      <option value="" disabled>Choose a county</option>
      {counties.map(county => <option key={county.id} value={county.id}>{county.name}</option>)}
    </select></label>
    <label className="rs-field">Street address<input name="street_address" value={street} onChange={event => setStreet(event.target.value)}
      required minLength={4} maxLength={150} placeholder="Street number and name or public park entrance" /></label>
    <div className="rs-guide-composer-fields">
      <label className="rs-field">City or neighborhood<input name="neighborhood" value={neighborhood}
        onChange={event => setNeighborhood(event.target.value)} required minLength={2} maxLength={80} /></label>
      <label className="rs-field">New York ZIP code<input name="postal_code" inputMode="text" value={postal}
        onChange={event => setPostal(event.target.value)} required pattern="[0-9]{5}(\x2D[0-9]{4})?" /></label>
    </div>
    <div className="rs-actions">{preview
      ? <VenueMap name={name.trim()} address={street.trim() + ', ' + neighborhood.trim() + ', NY ' + postal.trim()} />
      : <Button disabled>View on map</Button>}</div>
    <label className="rs-field">Evidence URL
      <input name="evidence_url" type="url" required maxLength={1000} placeholder="https://…" defaultValue={current?.evidence_url} />
      <small>Link to a public venue website, government page, or map listing that helps a reviewer check access.</small>
    </label>
    <details><summary>Visit details (optional)</summary>
      <div className="rs-guide-submission-form">
        {Object.entries(summaryFields).map(([key, label]) => {
          const field = key as keyof typeof summaryFields
          return <label key={key} className="rs-field">{label}
            <textarea name={key} rows={2} maxLength={summaryLimits[field]} defaultValue={current?.[field]} />
          </label>
        })}
      </div>
    </details>
    {error && <p className="rs-error" role="alert">{error}</p>}
    <div className="rs-actions">
      <Button type="submit" style="rs-primary" disabled={busy}>{current ? 'Resubmit place' : 'Submit for review'}</Button>
      <Button disabled={busy} onClick={cancel}>Cancel</Button>
    </div>
  </form>
}

function SubmissionSummary({ item }: { item: Submission }) {
  return <>
    <p className="rs-muted">{guideSports[item.sport]} · {guideSettings[item.setting]} · Submitted by {item.submitter}</p>
    <VenueEvidence name={item.name} address={item.address} county={item.county_name} evidence={item.evidence_url} mapUrl={item.map_url} />
    {item.description && <p className="rs-member-text">{item.description}</p>}
  </>
}

export function GuideSubmissions({ id, regions, open }: {
  id: string; regions: RegionState[]; open: (id: string) => void
}) {
  const [result, setResult] = useState<Submission | Submission[]>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const adding = id === 'add'
  const list = id === 'submissions'
  useEffect(() => {
    if (adding) return
    let live = true
    const path = list ? createPath : createPath + '/' + id.slice(submissionPrefix.length)
    request<Submission | Submission[]>(path).then(value => { if (live) setResult(value) },
      failure => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [id, adding, list])
  if (adding) return <>
    <Heading title="Add a place" />
    <SubmissionForm regions={regions} cancel={() => open('')}
      onSaved={item => open(submissionPrefix + item.id)} />
  </>
  const row = result && !Array.isArray(result) ? result : undefined
  return <>
    {!list && <Button style="rs-back" onClick={() => open('submissions')}>← My submissions</Button>}
    <Heading title={list ? 'My submissions' : row?.name ?? 'Venue submission'} />
    {error && <p role="alert" className="rs-error">{error}</p>}
    {!error && !result && <p role="status">Loading submissions…</p>}
    {Array.isArray(result) && (result.length ? <ul className="rs-report-list">
      {result.map(item => <li key={item.id} className="rs-panel rs-report-card">
        <div className="rs-friend-row"><h2>{item.name}</h2><span className="rs-chip">{statusLabels[item.status]}</span></div>
        <p className="rs-muted">{item.address}</p>
        <div><Button onClick={() => open(submissionPrefix + item.id)}>View submission</Button></div>
      </li>)}
    </ul> : <section className="rs-panel rs-guide-empty"><h2>No venue submissions yet</h2>
      <p className="rs-muted">You can submit a public sports venue for review.</p>
      <Button style="rs-primary" onClick={() => open('add')}>Add a place</Button></section>)}
    {row && <section className="rs-panel rs-report-card">
      <p role="status"><strong>{statusLabels[row.status]}</strong></p>
      {row.feedback && row.status !== 'approved' && <p className="rs-member-text"><strong>Reviewer feedback</strong><br />{row.feedback}</p>}
      {!editing && <SubmissionSummary item={row} />}
      {row.status === 'returned' && !editing && <div><Button onClick={() => setEditing(true)}>Correct and resubmit</Button></div>}
      {editing && <SubmissionForm current={row} regions={regions} cancel={() => setEditing(false)}
        onSaved={item => { setResult(item); setEditing(false) }} />}
      {row.published_venue_id && <div><Button onClick={() => open(row.published_venue_id!)}>Open published venue</Button></div>}
    </section>}
  </>
}

function VenueReviewItem({ item, next }: { item: Submission; next: (status: Submission['status']) => void }) {
  const [action, setAction] = useState<'approve' | 'return' | ''>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !action) return
    const fields = new FormData(event.currentTarget)
    setError('')
    setBusy(true)
    try {
      const result = await request<Submission>('moderation/venue-submissions/' + item.id + '/decision', 'POST',
        { action, reason: fields.get('reason'), revision: item.revision })
      next(result.status)
    } catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }

  return <article className="rs-panel rs-report-card" aria-label={item.name}>
    <h2>{item.name}</h2>
    <SubmissionSummary item={item} />
    <form className="rs-report-form" onSubmit={review}>
      <label className="rs-field">Decision
        <select value={action} required onChange={event => setAction(event.target.value as typeof action)}>
          <option value="" disabled>Choose a decision</option><option value="approve">Approve and publish</option>
          <option value="return">Return for correction</option>
        </select>
      </label>
      <label className="rs-field">Reviewer reason
        <textarea name="reason" maxLength={300} rows={2} required={action === 'return'} />
      </label>
      {error && <p className="rs-error" role="alert">{error}</p>}
      <div><Button style="rs-primary" type="submit" disabled={busy}>Record venue decision</Button></div>
    </form>
  </article>
}

export function VenueSubmissionQueue() {
  const [rows, setRows] = useState<Submission[]>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let live = true
    request<Submission[]>('moderation/venue-submissions').then(value => {
      if (live) { setRows(value); setError('') }
    }, failure => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [refresh])
  return <div className="rs-guide">
    <nav className="rs-actions" aria-label="Moderation views">
      <a className="rs-button" href="#/reports">My Reports</a>
      <a className="rs-button" href="#/reports/queue">Review queue</a>
    </nav>
    <Heading title="Venue submissions">Check the claimed address and public access before publishing.</Heading>
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {error && <p className="rs-error" role="alert">{error}</p>}
    {!rows && !error && <p role="status">Loading venue submissions…</p>}
    {rows && (rows.length ? <div className="rs-report-list">{rows.map(item => <VenueReviewItem key={item.id + '/' + item.revision} item={item}
      next={status => {
        setRows(items => items?.filter(entry => entry.id !== item.id))
        setNotice(status === 'approved' ? 'Venue approved and published.' : 'Submission returned to the member.')
        setRefresh(value => value + 1)
      }} />)}</div> : <p className="rs-panel rs-empty">No pending venue submissions.</p>)}
  </div>
}
