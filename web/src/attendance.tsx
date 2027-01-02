import { useEffect, useRef, useState, type FormEvent } from 'react'
import { message, request, type LedgerReference } from './api'
import { Button } from './views'

export function ShareActivity({ activityId }: { activityId: string }) {
  const url = new URL('/#/discover/' + activityId, window.location.origin).href
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (manual) { input.current?.focus(); input.current?.select() }
  }, [manual])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setManual(false)
      setCopied(true)
    } catch {
      if (manual) { input.current?.focus(); input.current?.select() }
      setManual(true)
    }
  }

  return <>
    <Button onClick={() => void copy()}>Share activity</Button>
    {copied && <p className="rs-muted" role="status">Activity link copied.</p>}
    {manual && <label className="rs-field">Copy this activity link
      <input ref={input} readOnly value={url} onFocus={event => event.target.select()} />
    </label>}
  </>
}

export function PrivateLedger({ activityId }: { activityId: string }) {
  const path = 'activities/' + activityId + '/ledger'
  const [state, setState] = useState<LedgerReference>()
  const [group, setGroup] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let live = true
    request<LedgerReference>(path).then(reference => { if (live) setState(reference) },
      error => { if (live) setError(message(error)) })
    return () => { live = false }
  }, [path, reload])

  async function change(groupId?: number) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await request<LedgerReference>(path, groupId === undefined ? 'DELETE' : 'PUT',
        groupId === undefined ? undefined : { group_id: groupId })
      setState(next)
      setEditing(false)
      setNotice(groupId === undefined ? 'Ledger link removed.' : 'Ledger link saved.')
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = Number(group)
    if (!/^[1-9][0-9]*$/.test(group) || !Number.isSafeInteger(id)) {
      setError('Enter a positive Ledger group ID.')
      return
    }
    void change(id)
  }

  if (state && !state.configured && !state.link) return null
  return <section className="rs-panel rs-description rs-private-ledger" aria-labelledby="private-ledger-title">
    <h2 id="private-ledger-title">Private Ledger link</h2>
    {error && <p className="rs-error" role="alert">{error}</p>}
    {notice && <p className="rs-muted" role="status">{notice}</p>}
    {!state && (error ? <Button onClick={() => { setError(''); setReload(value => value + 1) }}>Retry Ledger link</Button>
      : <p className="rs-muted" role="status">Loading Ledger link…</p>)}
    {state && <>
      {!state.configured && <p className="rs-muted">Configure the Ledger origin to link or open a group.</p>}
      {state.link && <p>Group {state.link.group_id}</p>}
      {state.configured && state.link && !state.link.url && <p className="rs-muted">Replace this reference to use the configured Ledger origin.</p>}
      {editing ? <form className="rs-content-editor" onSubmit={save}>
        <label className="rs-field">Ledger group ID
          <input value={group} maxLength={16} inputMode="numeric" required onChange={event => setGroup(event.target.value)} />
        </label>
        <div className="rs-actions">
          <Button type="submit" style="rs-primary" disabled={busy}>Save Ledger link</Button>
          <Button disabled={busy} onClick={() => { setEditing(false); setError('') }}>Cancel</Button>
        </div>
      </form> : <div className="rs-actions">
        {state.link?.url && <a className="rs-button" href={state.link.url}
          target="_blank" rel="noopener noreferrer">Open Ledger group</a>}
        {state.configured && <Button disabled={busy} onClick={() => {
          setGroup(state.link ? String(state.link.group_id) : '')
          setError('')
          setNotice('')
          setEditing(true)
        }}>{state.link ? 'Replace link' : 'Link an existing group'}</Button>}
        {state.link && <Button style="rs-danger" disabled={busy} onClick={() => void change()}>Remove link</Button>}
      </div>}
    </>}
  </section>
}
