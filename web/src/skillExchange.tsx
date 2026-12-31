import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message, request, type Exchange, type ExchangeStatus, type RegionState,
  type SkillListing, type SkillListingDetail } from './api'
import { ContentEditor } from './coordination'
import { RegionPicker } from './regions'
import { ReportControl } from './reports'
import { Button, Heading } from './views'

const statusLabels: Record<ExchangeStatus, string> = {
  pending: 'Pending', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn',
}

function useSkillResource<T>(path: string) {
  const [result, setResult] = useState<{ path: string; data: T }>()
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!path) return
    let live = true
    setError('')
    request<T>(path).then(data => { if (live) setResult({ path, data }) },
      failure => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [path, version])
  return { data: result?.path === path ? result.data : undefined, error,
    retry: () => setVersion(value => value + 1), replace: (data: T) => setResult({ path, data }) }
}

function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return <div className="rs-panel rs-actions">
    <p className="rs-error" role="alert">{error}</p><Button onClick={retry}>Retry</Button>
  </div>
}

function Status({ value }: { value: ExchangeStatus }) {
  return <span className="rs-chip" data-tone={value === 'accepted' ? 'joined' : 'open'}>{statusLabels[value]}</span>
}

export function SkillTerms({ teach, learn }: { teach: string; learn: string }) {
  return <dl className="rs-skill-fields">
    <div><dt>I can teach</dt><dd className="rs-member-text" dir="auto">{teach}</dd></div>
    <div><dt>I want to learn</dt><dd className="rs-member-text" dir="auto">{learn}</dd></div>
  </dl>
}

function ListingForm({ states, state, county, cancel, open }: {
  states: RegionState[]; state: string; county: string; cancel: () => void; open: (id: string) => void
}) {
  const [listingState, setListingState] = useState(state)
  const [listingCounty, setListingCounty] = useState(county)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    if (!listingCounty) {
      setError('Choose a county for this listing.')
      return
    }
    const form = new FormData(event.currentTarget)
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const created = await request<SkillListingDetail>('skill-listings', 'POST', {
        county_id: listingCounty, teach: form.get('teach'), learn: form.get('learn'),
        description: form.get('description'),
      })
      open(created.id)
    } catch (failure) { setError(message(failure)) }
    finally { pending.current = false; setBusy(false) }
  }
  return <form className="rs-panel rs-local-composer" aria-labelledby="skill-form-heading" onSubmit={submit}>
    <h2 id="skill-form-heading">New skill listing</h2>
    <div className="rs-region-filter"><RegionPicker states={states} stateId={listingState} countyId={listingCounty}
      onState={value => { setListingState(value); setListingCounty('') }} onCounty={setListingCounty} required /></div>
    <label className="rs-field">I can teach<input name="teach" maxLength={160} required /></label>
    <label className="rs-field">I want to learn<input name="learn" maxLength={160} required /></label>
    <label className="rs-field">Description<textarea name="description" maxLength={600} rows={3} required /></label>
    {error && <p className="rs-error" role="alert">{error}</p>}
    <div className="rs-actions">
      <Button type="submit" style="rs-primary" disabled={busy}>Publish listing</Button>
      <Button disabled={busy} onClick={cancel}>Cancel</Button>
    </div>
  </form>
}

export function SkillListings({ states, state, county, mine, open }: {
  states: RegionState[]; state: string; county: string; mine: boolean; open: (id: string) => void
}) {
  const [composing, setComposing] = useState(false)
  const scope = mine ? 'mine=true' : county ? 'county_id=' + encodeURIComponent(county)
    : state ? 'state_id=' + encodeURIComponent(state) : ''
  const { data, error, retry } = useSkillResource<SkillListing[]>(scope && 'skill-listings?' + scope)
  return <section className="rs-local-feed" aria-labelledby="skill-listings-heading">
    <div className="rs-section-title">
      <h2 id="skill-listings-heading">{mine ? 'My listings' : 'Skill Exchange'}</h2>
      {!composing && <Button style="rs-primary" onClick={() => setComposing(true)}>New skill listing</Button>}
    </div>
    <div className="rs-actions">
      <a className="rs-button" href={mine ? '#/skills' : '#/skills/mine'}>{mine ? 'Browse listings' : 'My listings'}</a>
      <a className="rs-button" href="#/exchanges">My exchanges</a>
    </div>
    {composing && <ListingForm states={states} state={state} county={county} open={open} cancel={() => setComposing(false)} />}
    {!scope ? <p className="rs-panel rs-empty">Choose a state or county to browse listings.</p>
      : error ? <LoadError error={error} retry={retry} />
      : !data ? <p role="status">Loading skill listings…</p>
      : data.length === 0 ? <p className="rs-panel rs-empty">
        {mine ? 'You have no skill listings yet.' : 'No skill listings in this area yet.'}</p>
      : <div className="rs-local-posts">{data.map(listing => (
        <a className="rs-panel rs-local-post" key={listing.id} href={'#/skills/' + listing.id}>
          <SkillTerms teach={listing.teach} learn={listing.learn} />
          <span className="rs-card-meta">{listing.owner} · {listing.region_name}{listing.closed ? ' · Closed' : ''}</span>
        </a>
      ))}</div>}
  </section>
}

export function SkillListingView({ id, viewRequest }: { id: string; viewRequest: (id: string) => void }) {
  const path = 'skill-listings/' + id
  const { data: listing, error, retry, replace } = useSkillResource<SkillListingDetail>(path)
  const [composing, setComposing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const pending = useRef(false)
  const intent = useRef<{ note: string; key: string } | undefined>(undefined)

  async function write(run: () => Promise<void>) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setActionError('')
    try { await run(); return true }
    catch (failure) { setActionError(message(failure)); return false }
    finally { pending.current = false; setBusy(false) }
  }

  function send(note: string) {
    if (intent.current?.note !== note) intent.current = { note, key: crypto.randomUUID() }
    const payload = intent.current
    return write(async () => {
      const exchange = await request<Exchange>(path + '/requests', 'POST', payload)
      viewRequest(exchange.id)
    })
  }

  return <>
    <a className="rs-button rs-back" href="#/skills">← Back to Skill Exchange</a>
    <Heading title="Skill listing" />
    {error ? <LoadError error={error} retry={retry} /> : !listing ? <p role="status">Loading skill listing…</p>
      : <article className="rs-panel rs-local-post">
        <span className="rs-card-meta">{listing.owner} · {listing.region_name}</span>
        <SkillTerms teach={listing.teach} learn={listing.learn} />
        <p className="rs-member-text" dir="auto">{listing.description}</p>
        {listing.closed && <p className="rs-muted">Closed to new requests.</p>}
        {actionError && <p className="rs-error" role="alert">{actionError}</p>}
        <div className="rs-actions">
          {listing.is_owner ? <>
            <Button disabled={busy} onClick={() => void write(async () => {
              replace(await request<SkillListingDetail>(path + '/availability', 'PUT', { closed: !listing.closed }))
            })}>{listing.closed ? 'Reopen listing' : 'Close listing'}</Button>
            <a className="rs-button" href="#/exchanges">My exchanges</a>
          </> : <>
            {listing.request && <Button onClick={() => viewRequest(listing.request!.id)}>
              View request · {statusLabels[listing.request.status]}
            </Button>}
            {!listing.closed && !composing && listing.request?.status !== 'pending' && listing.request?.status !== 'accepted' &&
              <Button style="rs-primary" onClick={() => setComposing(true)}>Request an exchange</Button>}
            <ReportControl postId={id} label="Report listing" />
          </>}
        </div>
        {composing && <ContentEditor label="Private note" submitLabel="Send request" limit={300} busy={busy} save={send}
          close={() => setComposing(false)} />}
      </article>}
  </>
}

export function MyExchanges() {
  const { data, error, retry } = useSkillResource<Exchange[]>('skill-requests')
  return <>
    <a className="rs-button rs-back" href="#/skills">← Back to Skill Exchange</a>
    <Heading title="My exchanges" />
    {error ? <LoadError error={error} retry={retry} /> : !data ? <p role="status">Loading exchanges…</p>
      : data.length === 0 ? <p className="rs-panel rs-empty">You have no exchange requests yet.</p>
      : <div className="rs-local-posts">{data.map(exchange => <a key={exchange.id} className="rs-panel rs-local-post"
        href={'#/exchanges/' + exchange.id}>
        <strong>{exchange.is_owner ? exchange.requester : exchange.owner}</strong>
        <span className="rs-member-text" dir="auto">{exchange.teach ?? 'Listing unavailable'}</span>
        <span className="rs-card-meta">{exchange.is_owner ? 'Received' : 'Sent'} · {statusLabels[exchange.status]}</span>
      </a>)}</div>}
  </>
}

export function ExchangeDetail({ id, fromInbox, onChange }: { id: string; fromInbox: boolean; onChange: () => void }) {
  const path = 'skill-requests/' + id
  const { data, error, retry, replace } = useSkillResource<Exchange & { note: string }>(path)
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function decide(status: Exclude<ExchangeStatus, 'pending'>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setActionError('')
    try {
      replace(await request<Exchange & { note: string }>(path + '/status', 'PUT', { status }))
      onChange()
    } catch (failure) { setActionError(message(failure)) }
    finally { pending.current = false; setBusy(false) }
  }

  return <>
    <a className="rs-button rs-back" href={fromInbox ? '#/inbox' : '#/exchanges'}>
      {fromInbox ? '← Back to Inbox' : '← Back to My exchanges'}
    </a>
    <Heading title="Exchange request" />
    {error ? <LoadError error={error} retry={retry} /> : !data ? <p role="status">Loading exchange request…</p>
      : <article className="rs-panel rs-local-post">
        <div className="rs-section-title">
          <h2>{data.is_owner ? 'From ' + data.requester : 'To ' + data.owner}</h2>
          <Status value={data.status} />
        </div>
        {data.teach !== null && data.learn !== null ? <SkillTerms teach={data.teach} learn={data.learn} />
          : <p className="rs-muted">Listing unavailable.</p>}
        <div><h3>Private note</h3><p className="rs-member-text" dir="auto">{data.note}</p></div>
        {actionError && <p className="rs-error" role="alert">{actionError}</p>}
        <div className="rs-actions">
          {data.status === 'pending' && (data.is_owner ? <>
            <Button style="rs-primary" disabled={busy} onClick={() => void decide('accepted')}>Accept request</Button>
            <Button disabled={busy} onClick={() => void decide('declined')}>Decline request</Button>
          </> : <Button style="rs-danger" disabled={busy} onClick={() => void decide('withdrawn')}>Withdraw request</Button>)}
          {data.listing_id && <a className="rs-button" href={'#/skills/' + data.listing_id}>View listing</a>}
        </div>
      </article>}
  </>
}
