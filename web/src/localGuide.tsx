import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message, request, type Member, type RegionState } from './api'
import { Button, Filter, Heading, LocationLinks } from './views'
import { GuideSubmissions, guideSports as sports, guideSettings as settings, isGuideSubmissionView } from './guideSubmissions'
import { VenueMap } from './guideMap'
import { ReportControl } from './reports'
import './localGuide.css'

const sportChoices = ['all', ...Object.keys(sports) as Sport[]] as const
const topics = { access: 'Access & parking', cost: 'Cost & booking', conditions: 'Court conditions', other: 'Other' } as const
const countyLabels: Record<string, string> = { 'us-ny-queens': 'Queens', 'us-ny-kings': 'Brooklyn', 'us-ny-nassau': 'Nassau' }
const noteDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
const newYorkDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
type Sport = keyof typeof sports
type Venue = {
  id: string; county_id: string; county_name: string; name: string; neighborhood: string; sport: Sport
  setting: keyof typeof settings; description: string; cost: string; booking: string; entrance: string
  facilities: string; is_sample: boolean; saved: boolean; note_count: number
  address: string | null
}
type Note = { id: number; author: string; visit_date: string; topic: keyof typeof topics; body: string }
export type VenueDetail = Venue & { notes: Note[]; map_url: string | null; public_source_url: string | null }
type GuideData = Venue[] | VenueDetail
type List = 'browse' | 'saved'
type Filters = { county: string; sport: 'all' | Sport; setting: string; search: string }
const emptyFilters: Filters = { county: '', sport: 'all', setting: '', search: '' }

function CourtArt({ venue }: { venue?: Venue }) {
  return <div className="rs-guide-art" data-sport={venue?.sport}>
    <span className="rs-guide-court" aria-hidden="true" />
    {venue && <span className="rs-guide-setting">{settings[venue.setting]}</span>}
  </div>
}

function SaveButton({ venue, busy, change }: { venue: Venue; busy: boolean; change: () => void }) {
  return <button className="rs-button" type="button" disabled={busy} aria-pressed={venue.saved}
    aria-label={'Save ' + venue.name} onClick={change}>{venue.saved ? 'Saved · Remove' : 'Save place'}</button>
}

export function LocalGuide({ id, fromSaved, member, regions, regionError, open, planActivity }: {
  id: string; fromSaved: boolean; member: Member; regions: RegionState[]; regionError: string
  open: (id: string, fromSaved?: boolean) => void
  planActivity: (venue: VenueDetail) => void
}) {
  const list: List = id === 'saved' || fromSaved ? 'saved' : 'browse'
  const submissionView = isGuideSubmissionView(id)
  const detail = id !== '' && id !== 'saved' && !submissionView
  const path = submissionView ? '' : detail ? 'local-guide/venues/' + id : list === 'saved' ? 'local-guide/saved' : 'local-guide/venues'
  const [filters, setFilters] = useState<Filters>({ ...emptyFilters, county: 'us-ny-queens' })
  const [result, setResult] = useState<{ path: string; data: GuideData }>()
  const [refresh, setRefresh] = useState(0)
  const [loadError, setLoadError] = useState<{ path: string; text: string }>()
  const [saveError, setSaveError] = useState<{ path: string; text: string }>()
  const [saving, setSaving] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const latest = useRef(0)
  const data = result?.path === path ? result.data : undefined
  const failed = loadError?.path === path ? loadError.text : ''

  useEffect(() => {
    if (!path) return
    const version = ++latest.current
    setLoadError(undefined)
    request<GuideData>(path).then(next => {
      if (version === latest.current) setResult({ path, data: next })
    }, failure => {
      if (version === latest.current) {
        setResult(undefined)
        setLoadError({ path, text: message(failure) })
      }
    })
    return () => { ++latest.current }
  }, [path, refresh])

  async function toggleSave(venue: Venue) {
    if (saving) return
    setSaving(venue.id)
    setSaveError(undefined)
    try {
      const { saved } = await request<{ saved: boolean }>('local-guide/venues/' + venue.id + '/save', venue.saved ? 'DELETE' : 'PUT')
      setResult(current => {
        if (!current) return current
        const patch = <T extends Venue>(item: T): T => item.id === venue.id ? { ...item, saved } : item
        if (!Array.isArray(current.data)) return { ...current, data: patch(current.data) }
        const items = current.data.map(patch)
        return { ...current, data: current.path === 'local-guide/saved' ? items.filter(item => item.saved) : items }
      })
      setRefresh(value => value + 1)
    } catch (failure) { setSaveError({ path, text: message(failure) }) }
    finally { setSaving('') }
  }

  function addNote(venueId: string, note: Note) {
    setResult(current => {
      if (!current || Array.isArray(current.data) || current.data.id !== venueId) return current
      const notes = [note, ...current.data.notes.filter(item => item.id !== note.id)]
      return { ...current, data: { ...current.data, notes, note_count: notes.length } }
    })
    setRefresh(value => value + 1)
  }

  const counties = regions.find(region => region.id === 'us-ny')?.counties ?? []
  const term = filters.search.trim().toLocaleLowerCase('en-US')
  const venues = Array.isArray(data) ? data.filter(venue => list === 'saved' ||
    ((!filters.county || venue.county_id === filters.county) && (filters.sport === 'all' || venue.sport === filters.sport)
      && (!filters.setting || venue.setting === filters.setting)
      && [venue.name, venue.neighborhood, venue.address, sports[venue.sport], settings[venue.setting]].join(' ').toLocaleLowerCase('en-US').includes(term))) : []
  const county = countyLabels[filters.county] ?? counties.find(item => item.id === filters.county)?.name
  return <div className="rs-guide">
    <Filter group="Local Guide views" choices={['', 'saved', 'add', 'submissions'] as const}
      value={submissionView ? id === 'add' ? 'add' : 'submissions' : list === 'browse' ? '' : 'saved'}
      label={option => ({ '': 'Browse', saved: 'Saved places', add: 'Add a place', submissions: 'My submissions' })[option]}
      onSelect={option => open(option)} />
    {submissionView ? <GuideSubmissions key={id} id={id} regions={regions} open={open} /> : <>
    {detail && <Button style="rs-back" onClick={() => open(list === 'saved' ? 'saved' : '')}>
      ← {list === 'saved' ? 'Saved places' : 'Browse places'}
    </Button>}
    {failed && <div className="rs-error rs-feedback" role="alert">{failed}
      <Button onClick={() => setRefresh(value => value + 1)}>Try again</Button></div>}
    {saveError?.path === path && <p className="rs-error" role="alert">{saveError.text}</p>}
    {!data && !failed && <p role="status">Loading {detail ? 'venue' : 'places'}…</p>}
    {detail && data && !Array.isArray(data) && <GuideDetail key={id} venue={data} member={member}
      planActivity={() => planActivity(data)}
      saving={!!saving} toggleSave={() => void toggleSave(data)} onPost={note => addNote(data.id, note)} />}
    {!detail && list === 'browse' && <>
      <section className="rs-guide-hero rs-panel">
        <div><span className="rs-eyebrow">Local Guide · New York</span><h1>Find a place to play</h1>
          <p className="rs-muted">Explore courts and gyms with practical notes from Community members.</p></div>
        <CourtArt />
      </section>
      <section className="rs-guide-filter rs-panel" aria-label="Find sports venues">
        {regionError && <p className="rs-error" role="alert">{regionError}</p>}
        <div className="rs-guide-filter-fields">
          <label className="rs-field">Search places
            <input type="search" placeholder="Venue, address, or neighborhood" ref={search} value={filters.search}
              onChange={event => setFilters({ ...filters, search: event.target.value })} /></label>
          <label className="rs-field">County
            <select value={filters.county} onChange={event => setFilters({ ...filters, county: event.target.value })}>
              <option value="">All New York counties</option>
              {counties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          <label className="rs-field">Setting
            <select value={filters.setting} onChange={event => setFilters({ ...filters, setting: event.target.value })}>
              <option value="">Any setting</option><option value="indoor">Indoor</option><option value="outdoor">Outdoor</option>
            </select></label>
        </div>
        <Filter group="Sport" choices={sportChoices} value={filters.sport}
          label={sport => sport === 'all' ? 'All sports' : sports[sport]} onSelect={sport => setFilters({ ...filters, sport })} />
      </section>
      {Array.isArray(data) && <div className="rs-section-title">
        <h2>{county ? 'Places in ' + county : 'Places in New York'}</h2>
        <span className="rs-muted" role="status">{venues.length} {venues.length === 1 ? 'place' : 'places'}</span>
      </div>}
      {Array.isArray(data) && !venues.length && <section className="rs-panel rs-guide-empty">
        <h3>{data.length ? 'No matching places' : 'No venues listed yet'}</h3>
        {data.length > 0 && <><p className="rs-muted">Try a different county, sport, setting, or search term.</p>
          <Button onClick={() => { setFilters(emptyFilters); search.current?.focus() }}>Clear filters</Button></>}
      </section>}
    </>}
    {!detail && list === 'saved' && <>
      <Heading title="Saved places" />
      {Array.isArray(data) && !venues.length && <section className="rs-panel rs-guide-empty">
        <h2>No saved places yet</h2><p className="rs-muted">Save a court or gym to find it here later.</p>
        <Button style="rs-primary" onClick={() => open('')}>Browse places</Button>
      </section>}
    </>}
    {!detail && venues.length > 0 && <div className="rs-grid">
      {venues.map(venue => <article key={venue.id} className="rs-guide-card rs-panel" aria-label={venue.name}>
        <CourtArt venue={venue} />
        <div className="rs-guide-card-body">
          <p className="rs-card-meta">{sports[venue.sport]} · {venue.neighborhood}, {countyLabels[venue.county_id] ?? venue.county_name}</p>
          <h3>{venue.name}</h3>
          <p>{venue.description}</p>
          <p className="rs-card-meta">{venue.is_sample && 'Fictional sample venue · '}
            {venue.note_count} {venue.note_count === 1 ? 'community note' : 'community notes'}</p>
          <div className="rs-actions">
            <button type="button" className="rs-button" aria-label={'View ' + venue.name}
              onClick={() => open(venue.id, list === 'saved')}>View place</button>
            <SaveButton venue={venue} busy={!!saving} change={() => void toggleSave(venue)} />
          </div>
        </div>
      </article>)}
    </div>}
    </>}
  </div>
}

function GuideDetail({ venue, member, saving, toggleSave, onPost, planActivity }: {
  venue: VenueDetail; member: Member; saving: boolean; toggleSave: () => void; onPost: (note: Note) => void
  planActivity: () => void
}) {
  const [compose, setCompose] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const topic = useRef<HTMLSelectElement>(null)
  const receipt = useRef<HTMLParagraphElement>(null)
  const submission = useRef<{ payload: string; key: string } | null>(null)
  const today = newYorkDate.format(new Date())

  useEffect(() => { if (compose) topic.current?.focus() }, [compose])
  useEffect(() => { if (feedback) receipt.current?.focus() }, [feedback])

  function toggleComposer() {
    setError('')
    setFeedback('')
    if (compose) trigger.current?.focus()
    setCompose(!compose)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending) return
    const fields = new FormData(event.currentTarget)
    const body = String(fields.get('body'))
    if ([...body.trim()].length < 12) {
      setError('Write at least 12 characters about your visit.')
      return
    }
    const draft = { topic: fields.get('topic'), visit_date: fields.get('visit_date'), body }
    const payload = JSON.stringify(draft)
    if (payload !== submission.current?.payload) submission.current = { payload, key: crypto.randomUUID() }
    setError('')
    setSending(true)
    try {
      const note = await request<Note>('local-guide/venues/' + venue.id + '/notes', 'POST',
        { ...draft, request_key: submission.current.key })
      onPost(note)
      submission.current = null
      setCompose(false)
      setFeedback('Update posted. It now appears in Community notes.')
    } catch (failure) { setError(message(failure)) }
    finally { setSending(false) }
  }

  return <>
    <header className="rs-panel rs-guide-detail-head">
      <CourtArt venue={venue} />
      <div className="rs-guide-detail-intro">
        <div><p className="rs-eyebrow">{sports[venue.sport]} · {venue.neighborhood} · {venue.county_name}</p>
          <h1>{venue.name}</h1><p className="rs-muted">{venue.description}</p>
          {venue.address && <p>{venue.address}</p>}
          {venue.is_sample && <p className="rs-card-meta">Fictional sample venue. The visit details are illustrative.</p>}
        </div>
        <SaveButton venue={venue} busy={saving} change={toggleSave} />
      </div>
      <div className="rs-guide-detail-actions">
        <Button style="rs-primary" onClick={planActivity}>Plan an activity here</Button>
        {venue.address && <div className="rs-actions"><VenueMap name={venue.name} address={venue.address} mapUrl={venue.map_url} />
          <LocationLinks destination={venue.address} mapUrl={null} /></div>}
        {venue.public_source_url && <a className="rs-button" href={venue.public_source_url}
          target="_blank" rel="noopener noreferrer">NYC Parks source</a>}
        <ReportControl venueId={venue.id} />
      </div>
    </header>
    <div className="rs-guide-detail-grid">
      <section className="rs-panel" aria-labelledby="guide-visit">
        <h2 id="guide-visit">Plan your visit</h2>
        <dl className="rs-guide-facts">
          {(['cost', 'booking', 'entrance', 'facilities'] as const).map(field =>
            <div key={field}><dt>{field}</dt><dd>{venue[field] || 'Not provided'}</dd></div>)}
        </dl>
      </section>
      <section className="rs-panel rs-guide-notes" aria-labelledby="guide-notes">
        <header className="rs-guide-notes-heading">
          <div><h2 id="guide-notes">Community notes</h2><p className="rs-muted">Newest posted first.</p></div>
          <button className="rs-button rs-primary" type="button" ref={trigger} aria-expanded={compose}
            aria-controls={compose ? 'guide-composer' : undefined} disabled={sending} onClick={toggleComposer}>Add an update</button>
        </header>
        {feedback && <p className="rs-notice" role="status" tabIndex={-1} ref={receipt}>{feedback}</p>}
        {compose && <form id="guide-composer" className="rs-guide-composer" aria-label="Add an update"
          onChange={() => { if (error) setError('') }} onSubmit={submit}>
          <p className="rs-muted">Posting as {member.name}. Community members can read this update.</p>
          <div className="rs-guide-composer-fields">
            <label className="rs-field">Topic
              <select name="topic" ref={topic} disabled={sending}>{Object.entries(topics).map(([key, label]) =>
                <option key={key} value={key}>{label}</option>)}</select></label>
            <label className="rs-field">Date of visit
              <input name="visit_date" type="date" required max={today} defaultValue={today} disabled={sending} /></label>
          </div>
          <label className="rs-field">What did you notice?
            <textarea name="body" required maxLength={280} disabled={sending}
              placeholder="For example, which entrance was open when you visited?" /></label>
          {error && <p className="rs-error" role="alert">{error}</p>}
          <div className="rs-actions"><Button style="rs-primary" type="submit" disabled={sending}>Post update</Button>
            <Button disabled={sending} onClick={toggleComposer}>Cancel</Button></div>
        </form>}
        {venue.notes.length ? <ol className="rs-guide-note-list" aria-label={'Updates for ' + venue.name}>
          {venue.notes.map(note => <li key={note.id} className="rs-guide-note">
            <header><div><strong>{note.author}</strong><p className="rs-card-meta">Visited{' '}
              <time dateTime={note.visit_date}>{noteDate.format(new Date(note.visit_date + 'T00:00:00Z'))}</time></p></div>
              <span className="rs-chip" data-tone="open">{topics[note.topic]}</span></header>
            <p className="rs-member-text" dir="auto">{note.body}</p>
            <div><ReportControl venueId={venue.id} noteId={note.id} /></div>
          </li>)}
        </ol> : <p className="rs-muted">No community notes yet. Share something you learned on your visit.</p>}
      </section>
    </div>
  </>
}
