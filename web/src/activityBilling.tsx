import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, message, request } from './api'
import { Button } from './views'

type LedgerMember = { id: number; display_name: string }
type Charge = { id: number; description: string; total_minor: number; original_payer: string }
type ChargeDetail = Charge & {
  allocations: { member_id: number; display_name: string; amount_minor: number }[]
}
type ActiveLedger = {
  status: 'active'; actor_id: number; members: LedgerMember[]; expenses: Charge[]
  invitees?: { id: string; name: string }[]
}
type Ledger = ActiveLedger | { status: 'empty' | 'invited' }
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const money = (minor: number) => dollars.format(minor / 100)

export function ActivityBilling({ activityId }: { activityId: string }) {
  const path = 'activities/' + activityId + '/billing'
  const [ledger, setLedger] = useState<Ledger>()
  const [detail, setDetail] = useState<ChargeDetail>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lock = useRef(false)
  const attempt = useRef<{ payload: string; key: string } | null>(null)

  useEffect(() => {
    let alive = true
    request<Ledger>(path).then(value => { if (alive) setLedger(value) }, failure => {
      if (alive && !(failure instanceof ApiError && failure.status === 404)) setError(message(failure))
    })
    return () => { alive = false }
  }, [path])

  async function run(operation: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await operation() }
    catch (failure) { setError(message(failure)) }
    finally {
      lock.current = false
      setBusy(false)
    }
  }

  function change(subpath: string, method: string, feedback: string, data?: unknown) {
    return run(async () => {
      await request(path + subpath, method, data)
      setLedger(await request<Ledger>(path))
      setNotice(feedback)
    })
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const memberId = new FormData(event.currentTarget).get('member_id')
    void change('/invitation', 'PUT', 'Ledger invitation sent. The attendee can accept it on this activity.', { member_id: memberId })
  }

  function addCharge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const amount = String(fields.get('amount')).trim()
    const [whole, cents = ''] = amount.split('.')
    const total = Number(whole) * 100 + Number(cents.padEnd(2, '0'))
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount) || total < 1 || total > 100_000_000) {
      setError('Enter an amount between $0.01 and $1,000,000.00 with at most two decimal places.')
      return
    }
    const draft = {
      description: String(fields.get('description')).trim(),
      total_minor: total,
      participant_ids: fields.getAll('participant').map(Number).sort((a, b) => a - b),
    }
    if (draft.participant_ids.length < 2) {
      setError('Choose at least one participant besides yourself.')
      return
    }
    const payload = JSON.stringify(draft)
    if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() }
    const key = attempt.current.key
    void run(async () => {
      const saved = await request<{ id: number }>(path + '/expenses', 'POST', { ...draft, key })
      setLedger(await request<Ledger>(path))
      setDetail(await request<ChargeDetail>(path + '/expenses/' + saved.id))
      attempt.current = null
      form.reset()
      setNotice('Expense recorded.')
    })
  }

  if (!ledger && !error) return null
  return <section className="rs-panel rs-description" aria-labelledby="activity-ledger-title">
    <h2 id="activity-ledger-title">Activity Ledger</h2>
    {error && <p className="rs-error" role="alert">{error}</p>}
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {ledger?.status === 'empty' && <>
      <p>Share expenses with attendees you explicitly invite.</p>
      <Button style="rs-primary" disabled={busy}
        onClick={() => void change('', 'POST', 'Activity ledger created.')}>Create activity ledger</Button>
    </>}
    {ledger?.status === 'invited' && <>
      <p>You have been invited to this activity’s private ledger.</p>
      <Button style="rs-primary" disabled={busy}
        onClick={() => void change('/accept', 'POST', 'You joined the activity ledger.')}>Accept ledger invitation</Button>
    </>}
    {ledger?.status === 'active' && <>
      {!!ledger.invitees?.length && <form className="rs-report-form" onSubmit={invite}>
        <label className="rs-field">Registered attendee
          <select name="member_id" required defaultValue="" disabled={busy}>
            <option value="" disabled>Choose an attendee</option>
            {ledger.invitees.map(member => <option key={member.id} value={member.id}>
              {member.name} (@{member.id})
            </option>)}
          </select>
        </label>
        <div><Button type="submit" disabled={busy}>Send ledger invitation</Button></div>
      </form>}
      <h3>Expenses</h3>
      {ledger.expenses.length ? <ul className="rs-members">
        {ledger.expenses.map(charge => <li key={charge.id}>
          <Button disabled={busy} onClick={() => void run(async () => {
            setDetail(await request<ChargeDetail>(path + '/expenses/' + charge.id))
          })}>{charge.description} · {money(charge.total_minor)}</Button>
        </li>)}
      </ul> : <p className="rs-muted">No expenses recorded yet.</p>}
      {detail && <section className="rs-panel" aria-label="Expense split">
        <h3>{detail.description}</h3>
        <p>{money(detail.total_minor)} paid by {detail.original_payer}</p>
        <ul className="rs-members">{detail.allocations.map(item =>
          <li key={item.member_id}>{item.display_name} · {money(item.amount_minor)}</li>)}</ul>
      </section>}
      {ledger.members.length > 1 ? <form className="rs-report-form" onSubmit={addCharge}>
        <h3>Add an expense</h3>
        <label className="rs-field">Expense description
          <input name="description" required maxLength={160} disabled={busy} />
        </label>
        <label className="rs-field">Amount (USD)
          <input name="amount" required inputMode="decimal" placeholder="40.00" maxLength={11} disabled={busy} />
        </label>
        <fieldset disabled={busy} className="rs-field">
          <legend>Split equally with</legend>
          {ledger.members.map(member => member.id === ledger.actor_id
            ? <div key={member.id}>
              <input name="participant" type="hidden" value={member.id} />{member.display_name} (you)
            </div>
            : <label key={member.id}><input type="checkbox" name="participant" value={member.id} defaultChecked /> {member.display_name}</label>)}
        </fieldset>
        <div><Button type="submit" style="rs-primary" disabled={busy}>Record expense</Button></div>
      </form> : <p className="rs-muted">An attendee must accept a ledger invitation before you can split an expense.</p>}
    </>}
  </section>
}
