import { useState, type FormEvent } from 'react'
import type { Activity } from './api'
import { Button } from './views'

export function WaitlistActions({ activity, busy, join, confirm, leave }: {
  activity: Activity; busy: boolean; join: (key: string) => void; confirm: () => void; leave: () => void
}) {
  const [key, setKey] = useState<string>()
  const [consent, setConsent] = useState(false)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (key && consent && !busy) join(key)
  }

  if (activity.waitlist_state) return <>
    {activity.waitlist_state === 'queued' && <p>You’ll be registered automatically if a spot reaches your place in line.</p>}
    {activity.waitlist_state === 'confirm' && <>
      <p>The schedule changed. Confirm the time and location above to be eligible for automatic registration again.</p>
      <Button style="rs-primary" disabled={busy} onClick={confirm}>Confirm new schedule</Button>
    </>}
    <Button disabled={busy} onClick={leave}>Leave waitlist</Button>
  </>

  if (!key) return <Button style="rs-primary" disabled={busy}
    onClick={() => setKey(crypto.randomUUID())}>Join waitlist</Button>

  return <form className="rs-waitlist-consent" onSubmit={submit}>
    <label>
      <input type="checkbox" required checked={consent} disabled={busy}
        onChange={event => setConsent(event.target.checked)} />
      Register me automatically if a spot becomes available for this schedule.
    </label>
    <div className="rs-actions">
      <Button type="submit" style="rs-primary" disabled={!consent || busy}>Confirm waitlist</Button>
      <Button disabled={busy} onClick={() => { setKey(undefined); setConsent(false) }}>Back</Button>
    </div>
  </form>
}
