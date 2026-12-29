import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message, request, type Activity } from './api'
import { Button, LocationLinks } from './views'

type Meetup = {
  meeting_point: string
  recognition: string
  host_arrived: boolean
  arrival_open: boolean
  photo_version: string | null
  my_arrived?: boolean
  participants?: { id: number; name: string; arrived: boolean }[]
}

export function MeetupCard({ activity, host, focus }: { activity: Activity; host: boolean; focus: boolean }) {
  const path = 'activities/' + activity.id + '/meet-up'
  const [card, setCard] = useState<Meetup>()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const fetchVersion = useRef(0)
  const ready = !!card || !!error

  useEffect(() => {
    function load() {
      const version = ++fetchVersion.current
      request<Meetup>(path).then(next => {
        if (version === fetchVersion.current) { setCard(next); setError('') }
      }, failure => {
        if (version === fetchVersion.current) { setCard(undefined); setError(message(failure)) }
      })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      ++fetchVersion.current
      window.removeEventListener('focus', load)
    }
  }, [path, activity.revision])

  useEffect(() => {
    if (!focus) return
    heading.current?.focus({ preventScroll: true })
    if (!ready) return
    const frame = requestAnimationFrame(() => {
      const top = heading.current?.getBoundingClientRect().top
      if (top !== undefined) window.scrollTo({ top: window.scrollY + top - 18, behavior: 'instant' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focus, ready])

  async function change(route: string, method = 'PUT', values?: unknown) {
    setSaving(true)
    setError('')
    ++fetchVersion.current
    try {
      const next = await request<Meetup>(path + route, method, values)
      ++fetchVersion.current
      setCard(next)
      if (!route) setEditing(false)
      return true
    } catch (failure) { setError(message(failure)); return false }
    finally { setSaving(false) }
  }

  function saveDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    void change('', 'PUT', { meeting_point: fields.get('meeting_point'), recognition: fields.get('recognition') })
  }

  async function savePhoto(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const photo = new FormData(form).get('venue_photo')
    if (!(photo instanceof File) || !photo.size) { setError('Choose a venue photo.'); return }
    if (photo.size > 4 * 1024 * 1024) { setError('Choose a venue photo no larger than 4 MB.'); return }
    if (await change('/photo', 'PUT', photo)) form.reset()
  }

  return <section className="rs-panel rs-description rs-meetup" aria-labelledby="meet-up-card">
    <h2 id="meet-up-card" tabIndex={-1} ref={heading}>Meet-up Card</h2>
    {error && <p className="rs-error" role="alert">{error}</p>}
    {!card && !error && <p role="status">Loading meet-up details…</p>}
    {card && <>
      <dl className="rs-info rs-meetup-info">
        {focus && <div><dt>Location</dt><dd>{activity.place}
          <LocationLinks destination={activity.place} region={activity.region_name}
            mapUrl={activity.map_url} mapLabel="Meet-up map" />
        </dd></div>}
        <div><dt>Meet at</dt><dd className="rs-member-text" dir="auto">{card.meeting_point || 'Meeting point pending'}</dd></div>
        {card.recognition && <div><dt>Look for</dt><dd className="rs-member-text" dir="auto">{card.recognition}</dd></div>}
      </dl>
      {editing ? <form className="rs-report-form" onSubmit={saveDetails}>
        <label className="rs-field">Meeting point
          <input name="meeting_point" required maxLength={120} defaultValue={card.meeting_point} />
        </label>
        <label className="rs-field">How to recognize you (optional)
          <textarea name="recognition" rows={2} maxLength={300} defaultValue={card.recognition} />
        </label>
        <small>Only you and registered participants can see these details.</small>
        <div className="rs-actions">
          <Button style="rs-primary" type="submit" disabled={saving}>Save meet-up details</Button>
          <Button disabled={saving} onClick={() => { setEditing(false); setError('') }}>Back</Button>
        </div>
      </form> : host && <Button disabled={saving} onClick={() => setEditing(true)}>Edit meet-up details</Button>}
      <div className="rs-meetup-arrival">
        <div className="rs-actions" aria-live="polite">
          {card.host_arrived ? <span className="rs-chip" data-tone="joined">Host Is Here</span>
            : host && card.arrival_open
              ? <Button style="rs-primary" disabled={saving} onClick={() => void change('/arrival')}>Host Is Here</Button>
              : <span className="rs-muted">Host has not checked in.</span>}
          {!host && (card.my_arrived ? <span className="rs-chip" data-tone="joined">You are checked in</span>
            : card.arrival_open && <Button style="rs-primary" disabled={saving}
              onClick={() => void change('/arrival')}>I'm Here</Button>)}
        </div>
        {!card.arrival_open && <small className="rs-muted">Check-in is available on the activity day, New York time.</small>}
      </div>
      {card.photo_version && <VenuePhoto key={card.photo_version} src={'/api/' + path + '/photo/' + card.photo_version} />}
      {host && <form className="rs-report-form rs-meetup-photo-form" onSubmit={savePhoto}>
        <label className="rs-field">Venue photo (optional)
          <small id="venue-photo-audience">Only you and registered participants can see it. Use a still JPEG, PNG, or WebP up to 4 MB.</small>
          <input type="file" name="venue_photo" accept="image/jpeg,image/png,image/webp" required
            aria-describedby="venue-photo-audience" disabled={saving} />
        </label>
        <div className="rs-actions">
          <Button type="submit" disabled={saving}>{card.photo_version ? 'Replace venue photo' : 'Add venue photo'}</Button>
          {card.photo_version && <Button disabled={saving}
            onClick={() => void change('/photo', 'DELETE')}>Remove venue photo</Button>}
        </div>
      </form>}
      {card.participants && <section aria-label="Participant arrivals">
        <h3>Participant arrivals</h3>
        {card.participants.length ? <ul className="rs-members">
          {card.participants.map(item => <li key={item.id}>
            <span dir="auto">{item.name}</span> · {item.arrived ? 'Here' : 'Not checked in'}
          </li>)}
        </ul> : <p>No one has registered yet.</p>}
      </section>}
    </>}
  </section>
}

function VenuePhoto({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? <p role="status">Venue photo unavailable.</p> : <figure className="rs-venue-photo">
    <img src={src} alt="Venue landmark for the meeting point" onError={() => setFailed(true)} />
    <figcaption>Venue photo</figcaption>
  </figure>
}
