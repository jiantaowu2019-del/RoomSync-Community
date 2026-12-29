import { useState, type FormEvent, type ReactNode } from 'react'
import { isApprovedMapUrl, kindLabels, kinds, outcomeLabels, type Activity, type Change, type Draft, type Member, type RegionState,
  type Visibility } from './api'
import { RegionPicker } from './regions'

const dateLabel = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
export const time = (value: string) => dateLabel.format(new Date(value))
export const isClosed = (item: Activity) => item.cancelled || item.started || Date.parse(item.starts) <= Date.now()
export const spots = (item: Activity) => item.capacity - item.active_count
export const labels = { starts: 'Start time', place: 'Meeting location', map_url: 'Meeting map link', region: 'Region' }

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
  let label = `${spots(item)} spots left`
  let tone = 'open'
  if (item.cancelled) [label, tone] = ['Activity cancelled', 'cancelled']
  else if (item.outcome) [label, tone] = [outcomeLabels[item.outcome], item.outcome === 'held' ? 'joined' : 'closed']
  else if (item.waitlist_state === 'closed') [label, tone] = ['Waitlist closed', 'closed']
  else if (item.waitlist_state === 'confirm') [label, tone] = ['Waitlist confirmation needed', 'open']
  else if (item.waitlist_state === 'queued') [label, tone] = ['Waitlisted', 'open']
  else if (isClosed(item)) [label, tone] = ['Registration closed', 'closed']
  else if (item.registration === 'joined') [label, tone] = ['Registered', 'joined']
  else if (item.invitation === 'declined') [label, tone] = ['Invitation declined', 'cancelled']
  else if (host) label = spots(item) ? 'Organizer' : 'Organizer · Full'
  else if (!spots(item)) [label, tone] = ['Full', 'full']
  else if (item.registration === 'withdrawn') [label, tone] = ['Registration cancelled', 'cancelled']
  else if (item.invitation === 'invited') label = 'Invited'
  return <span className="rs-chip" data-tone={tone}>{label}</span>
}

export function Filter<T extends string>({ group, choices, value, onSelect, label = choice => choice }: {
  group: string; choices: readonly T[]; value: T; onSelect: (value: T) => void; label?: (choice: T) => string
}) {
  return <div className="rs-filters" role="group" aria-label={group}>
    {choices.map(choice => <button key={choice} type="button" className="rs-button"
      aria-pressed={choice === value} onClick={() => onSelect(choice)}>{label(choice)}</button>)}
  </div>
}

export function Cards({ items, member, open, changed, empty, nextStep, actions }: {
  items: Activity[]; member: Member; open: (id: string) => void; changed: Set<string>; empty: string
  nextStep?: (item: Activity) => string; actions?: (item: Activity) => ReactNode
}) {
  if (!items.length) return <p className="rs-panel rs-empty">{empty}</p>
  return <div className="rs-grid">{items.map(item =>
    <article className="rs-card-group" key={item.id} aria-label={item.title}>
      <button className="rs-card" type="button" onClick={() => open(item.id)}>
        <span className="rs-cover" data-kind={item.kind}>{kindLabels[item.kind]}</span>
        <span className="rs-card-text">
          <span className="rs-card-title">{item.title}</span>
          <span className="rs-card-meta">{time(item.starts)} · {item.place}</span>
          {item.region_name && <span className="rs-card-meta">{item.region_name}</span>}
          <span className="rs-badges"><Chip item={item} member={member} />
            {!isClosed(item) && <span className="rs-card-meta">{spots(item)} spots left</span>}
            {item.registration === 'withdrawn' && !item.waitlist_id && <span className="rs-card-meta">Previously cancelled</span>}
            {changed.has(item.id) && <span className="rs-chip" data-tone="open">Schedule changed</span>}
          </span>
          {nextStep && <span className="rs-card-next">{nextStep(item)} →</span>}
        </span>
      </button>
      {actions && <div className="rs-actions rs-card-actions">{actions(item)}</div>}
    </article>
  )}</div>
}

export function Hero({ item, member, open }: { item: Activity; member: Member; open: () => void }) {
  return <article className="rs-hero">
    <div className="rs-hero-content"><span className="rs-eyebrow">{kindLabels[item.kind]}</span>
      <h2>{item.title}</h2><p>{time(item.starts)} · {item.place}</p>
      <div className="rs-hero-bottom"><Button style="rs-primary" onClick={open}>View activity →</Button>
        <Chip item={item} member={member} /><span className="rs-card-meta">{spots(item)} spots left</span>
      </div>
    </div>
    <div className="rs-court" aria-hidden="true"><span className="rs-shuttle" /></div>
  </article>
}

export function ActivityHeader({ item, organizer, preview = false, visibility = 'public' }: {
  item: Draft; organizer: string; preview?: boolean; visibility?: Visibility
}) {
  return <div className="rs-detail-hero"><span className="rs-eyebrow">{kindLabels[item.kind]}
    {visibility === 'invite_only' ? ' · Invite only' : ''}</span>
    {preview ? <h2>{item.title}</h2> : <h1>{item.title}</h1>}<p className="rs-muted">Hosted by {organizer}</p>
  </div>
}

export function LocationLinks({ destination, region, mapUrl, mapLabel = 'Open map' }: {
  destination?: string; region?: string | null; mapUrl: string | null; mapLabel?: string
}) {
  let directions: string | undefined
  const address = destination?.trim()
  if (address) {
    const hasZip = /\b\d{5}(?:-\d{4})?(?:,?\s+(?:USA|United States))?$/i.test(address)
    const needsRegion = region && !hasZip && !address.toLowerCase().includes(region.toLowerCase())
    const params = new URLSearchParams({ api: '1', destination: needsRegion ? address + ', ' + region : address })
    directions = 'https://www.google.com/maps/dir/?' + params
  }
  if (!directions && !mapUrl) return null
  return <div className="rs-map-actions">
    {directions && <a className="rs-map-link" href={directions} target="_blank"
      rel="noopener noreferrer">Get Directions</a>}
    {mapUrl && <a className="rs-map-link" href={mapUrl} target="_blank" rel="noopener noreferrer">{mapLabel}</a>}
  </div>
}

export function Facts({ item, availability, region, showDirections = false }: {
  item: Draft; availability: string; region?: string | null; showDirections?: boolean
}) {
  return <section className="rs-panel" aria-label="Activity time, location and capacity"><dl className="rs-info">
    <div><dt>Time</dt><dd>{time(item.starts)}</dd></div>
    <div><dt>Location</dt><dd>{item.place}
      <LocationLinks destination={showDirections ? item.place : undefined} region={region} mapUrl={item.map_url} />
    </dd></div>
    {region && <div><dt>Region</dt><dd>{region}</dd></div>}
    <div><dt>Spots</dt><dd>{availability}</dd></div>
  </dl></section>
}

export function Description({ note }: { note: string }) {
  return <section className="rs-panel rs-description"><h2>Description</h2><p dir="auto">{note || 'No description yet.'}</p></section>
}

export function Changes({ changes }: { changes: Change[] }) {
  return <dl className="rs-change-list">{changes.map(({ field, before, after }) => <div key={field}>
    <dt>{labels[field]}</dt><dd>
      <div><small>Previous</small><span>{field === 'starts' ? time(before) : before ?? (field === 'region' ? 'No region' : 'No map link')}</span></div>
      <div><small>New</small><strong>{field === 'starts' ? time(after) : after ?? (field === 'region' ? 'No region' : 'No map link')}</strong></div>
    </dd>
  </div>)}</dl>
}

export type FormDraft = Omit<Draft, 'capacity'> & { capacity: string }
export const toLocalInput = (value: string) => {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}
export const blankDraft: FormDraft = { title: '', kind: 'sports', starts: '', place: '', map_url: null, county_id: null, capacity: '', note: '' }

export function ActivityForm({ form, setForm, activity, busy, submit, back, regions, audience, lockedRegion, duplicateSource }: {
  form: FormDraft; setForm: (draft: FormDraft) => void; activity: Activity | null;
  busy: boolean; submit: (draft: Draft) => void; back: () => void; regions: RegionState[]; audience?: ReactNode
  lockedRegion?: string
  duplicateSource?: Activity
}) {
  const locked = !!activity?.active_count
  const [selectedState, setSelectedState] = useState<string>()
  const stateId = selectedState ?? activity?.state_id ?? duplicateSource?.state_id ?? regions.find(state =>
    state.counties.some(county => county.id === form.county_id))?.id ?? ''
  const set = <K extends keyof FormDraft>(key: K, value: FormDraft[K]) => setForm({ ...form, [key]: value })
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const target = event.currentTarget
    const title = target.elements.namedItem('title') as HTMLInputElement
    const place = target.elements.namedItem('place') as HTMLInputElement
    const starts = target.elements.namedItem('starts') as HTMLInputElement
    title.setCustomValidity(form.title.trim() ? '' : 'Enter an activity title.')
    place.setCustomValidity(form.place.trim() ? '' : 'Enter a public meeting location.')
    const map = target.elements.namedItem('map_url') as HTMLInputElement
    map.setCustomValidity(!form.map_url || isApprovedMapUrl(form.map_url) ? ''
      : 'Enter an HTTPS link to Google Maps, Apple Maps or OpenStreetMap.')
    const keepTime = activity && toLocalInput(activity.starts) === form.starts
    const parsed = keepTime ? new Date(activity.starts) : new Date(form.starts)
    const repeatsTime = duplicateSource && form.starts === toLocalInput(duplicateSource.starts)
    starts.setCustomValidity(repeatsTime ? 'Choose a different start time for the new activity.'
      : parsed.getTime() > Date.now() ? '' : 'Choose a start time in the future.')
    const capacity = target.elements.namedItem('capacity') as HTMLInputElement
    capacity.setCustomValidity(form.capacity ? '' : 'Enter the number of participant spots.')
    if (!target.reportValidity()) return
    submit({ ...form, starts: parsed.toISOString(), capacity: Number(form.capacity) })
  }
  return <>
    <Heading title={duplicateSource ? 'Duplicate Activity' : activity ? 'Edit activity' : 'Publish activity'}>
      {duplicateSource ? 'Choose a new start time and who can join before previewing.'
        : locked ? 'Review schedule changes and their recipients before saving.'
        : activity ? 'Changes will appear in the activity details.' : 'Members can view and join the activity after you publish it.'}
    </Heading>
    <form className="rs-panel rs-form" onSubmit={handleSubmit} noValidate autoComplete="off"
      onInput={event => (event.target as HTMLInputElement).setCustomValidity('')}>
      <label className="rs-field rs-wide">Activity title
        <input name="title" required readOnly={locked} maxLength={55} placeholder="e.g., Saturday badminton"
          value={form.title} onChange={e => set('title', e.target.value)} />
      </label>
      <label className="rs-field">Category
        <select name="kind" disabled={locked} value={form.kind} onChange={e => set('kind', e.target.value as FormDraft['kind'])}>
          {kinds.map(kind => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}
        </select>
      </label>
      <label className="rs-field">Start time
        <input type="datetime-local" name="starts" required value={form.starts} onChange={e => set('starts', e.target.value)} />
      </label>
      <label className="rs-field">Public meeting location
        <input name="place" required maxLength={100} placeholder="e.g., North Sports Hall, Court 2"
          value={form.place} onChange={e => set('place', e.target.value)} />
      </label>
      {lockedRegion ? <div className="rs-field rs-wide">Region <p className="rs-muted">{lockedRegion}</p></div>
        : <RegionPicker states={regions} stateId={stateId} countyId={form.county_id ?? ''}
        onState={id => { setSelectedState(id); set('county_id', null) }}
        onCounty={id => set('county_id', id || null)} required={!activity || !!stateId} />}
      <label className="rs-field">Participant spots
        <input type="number" name="capacity" required readOnly={locked} min={1} max={99} step={1}
          value={form.capacity} onChange={e => set('capacity', e.target.value)} />
        <small>Enter how many other members can register.</small>
      </label>
      <label className="rs-field rs-wide">Map link (optional)
        <input type="url" name="map_url" maxLength={2048} value={form.map_url ?? ''}
          placeholder="https://www.google.com/maps/…" onChange={e => set('map_url', e.target.value || null)} />
        <small>Use Google Maps, Apple Maps or OpenStreetMap.</small>
      </label>
      <label className="rs-field rs-wide">Description
        <textarea name="note" maxLength={600} placeholder="Describe the activity or what to bring"
          value={form.note} onChange={e => set('note', e.target.value)} />
      </label>
      {audience}
      <div className="rs-actions rs-wide">
        <Button type="submit" style="rs-primary" disabled={busy}>{locked ? 'Review changes' : activity ? 'Save changes' : 'Preview activity'}</Button>
        <Button disabled={busy} onClick={back}>Back</Button>
      </div>
    </form>
  </>
}
