import { useState, type FormEvent } from 'react'
import { message, outcomeLabels, request, type Activity, type Outcome } from './api'
import { Button } from './views'

export function OutcomePanel({ activity, canEdit, disabled, onSaved, planNext }: {
  activity: Activity; canEdit: boolean; disabled: boolean; onSaved: (item: Activity) => void; planNext: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [revision, setRevision] = useState(activity.revision)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const fields = new FormData(event.currentTarget)
    setSaving(true)
    setError('')
    try {
      onSaved(await request<Activity>('activities/' + activity.id + '/outcome', 'PUT', {
        status: fields.get('status'), summary: fields.get('summary'), revision,
      }))
      setEditing(false)
    } catch (failure) { setError(message(failure)) }
    finally { setSaving(false) }
  }

  return <section className="rs-panel rs-description" aria-labelledby="activity-outcome">
    <h2 id="activity-outcome">Activity outcome</h2>
    {editing ? <form className="rs-report-form" onSubmit={save}>
      <label className="rs-field">Outcome
        <select name="status" required defaultValue={activity.outcome ?? ''}>
          <option value="" disabled>Choose an outcome</option>
          {(Object.keys(outcomeLabels) as Outcome[]).map(status => <option key={status} value={status}>{outcomeLabels[status]}</option>)}
        </select>
      </label>
      <label className="rs-field">Summary (optional)
        <textarea name="summary" rows={3} maxLength={500} defaultValue={activity.outcome_summary ?? ''} />
        <small>People who can view the activity can read this summary.</small>
      </label>
      {error && <p className="rs-error" role="alert">{error}</p>}
      <div className="rs-actions">
        <Button type="submit" style="rs-primary" disabled={disabled || saving}>Save outcome</Button>
        <Button disabled={saving} onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </form> : <>
      <p>{activity.outcome ? outcomeLabels[activity.outcome] : 'Outcome pending'}</p>
      {activity.outcome_summary && <p className="rs-member-text" dir="auto">{activity.outcome_summary}</p>}
      {canEdit && <div className="rs-actions">
        {activity.outcome && <Button style="rs-primary" disabled={disabled} onClick={planNext}>Plan next activity</Button>}
        <Button disabled={disabled} onClick={() => {
          setRevision(activity.revision)
          setError('')
          setEditing(true)
        }}>{activity.outcome ? 'Edit outcome' : 'Record outcome'}</Button>
      </div>}
    </>}
  </section>
}
