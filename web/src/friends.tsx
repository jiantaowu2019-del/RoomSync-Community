import { useEffect, useState, type FormEvent } from 'react'
import { message, request, type FriendRelationship, type Member, type Visibility } from './api'
import { Button, Heading } from './views'
import { AccountInvite } from './accounts'

export function FriendsPage({ relationships, onChange, error, focusRequest }: {
  relationships: FriendRelationship[] | undefined
  onChange: (items: FriendRelationship[]) => void
  error: string
  focusRequest?: string
}) {
  const [username, setUsername] = useState('')
  const [person, setPerson] = useState<Member>()
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setNotice('')
    setFailure('')
    try { await action() }
    catch (error) { setFailure(message(error)) }
    finally { setBusy(false) }
  }

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPerson(undefined)
    void run(async () => setPerson(await request<Member>('friends/find/' + encodeURIComponent(username))))
  }

  function answer(id: number, status: 'accepted' | 'declined') {
    void run(async () => {
      onChange(await request<FriendRelationship[]>('friends/requests/' + id, 'PATCH', { status }))
      setNotice(status === 'accepted' ? 'Friend request accepted.' : 'Friend request declined.')
    })
  }

  const accepted = relationships?.filter(item => item.status === 'accepted')
  const requests = relationships?.filter(item => item.status !== 'accepted')
  const existing = relationships?.find(item => item.username === person?.id)
  const ready = !!relationships
  const targetExists = requests?.some(item => 'friend-request-' + item.id === focusRequest)
  useEffect(() => {
    if (ready && focusRequest) {
      (document.getElementById(focusRequest) ?? document.getElementById('friend-requests'))?.focus()
    }
  }, [ready, targetExists, focusRequest])
  return <>
    <Heading title="Friends" />
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {(failure || error) && <p className="rs-error" role="alert">{failure || error}</p>}
    <section className="rs-panel rs-friends-section" aria-labelledby="find-friend">
      <h2 id="find-friend">Find by username</h2>
      <form className="rs-content-editor" onSubmit={find}>
        <label className="rs-field">Username
          <input autoComplete="off" required maxLength={64} value={username}
            onChange={event => { setUsername(event.target.value); setPerson(undefined) }} />
        </label>
        <div><Button type="submit" style="rs-primary" disabled={busy}>Find user</Button></div>
      </form>
      {person && <div className="rs-friend-row">
        <span><strong>{person.name}</strong> <span className="rs-muted">@{person.id}</span></span>
        {existing ? <span className="rs-muted">{existing.status === 'accepted' ? 'Friend'
          : existing.status === 'declined' ? 'Request declined' : 'Request pending'}</span>
          : <Button disabled={busy || !relationships} onClick={() => void run(async () => {
            onChange(await request<FriendRelationship[]>('friends/requests', 'POST', { username: person.id }))
            setNotice('Friend request sent.')
          })}>Send friend request</Button>}
      </div>}
    </section>
    <AccountInvite />
    <section className="rs-panel rs-friends-section" aria-labelledby="friend-requests">
      <h2 id="friend-requests" tabIndex={-1}>Requests</h2>
      {!requests ? <p role="status">Loading requests…</p>
        : requests.length === 0 ? <p className="rs-muted">No requests.</p>
        : <ul className="rs-friends-list">{requests.map(item => <li key={item.id} className="rs-friend-row"
          id={'friend-request-' + item.id} tabIndex={-1}>
          <span><strong>{item.name}</strong> <span className="rs-muted">@{item.username}</span></span>
          {item.status === 'pending' && item.incoming ? <div className="rs-actions">
            <Button disabled={busy} onClick={() => answer(item.id, 'accepted')}>Accept {item.name}</Button>
            <Button disabled={busy} onClick={() => answer(item.id, 'declined')}>Decline {item.name}</Button>
          </div> : <span className="rs-muted">{item.status === 'pending' ? 'Awaiting response' : 'Declined'}</span>}
        </li>)}</ul>}
    </section>
    <section className="rs-panel rs-friends-section" aria-labelledby="accepted-friends">
      <h2 id="accepted-friends">Accepted friends</h2>
      {accepted?.length ? <ul className="rs-friends-list">{accepted.map(item => <li key={item.id}>
        <strong>{item.name}</strong> <span className="rs-muted">@{item.username}</span>
      </li>)}</ul> : relationships && <p className="rs-muted">No accepted friends yet.</p>}
    </section>
  </>
}

export function AudiencePicker({ visibility, onVisibility, invitees, onInvitees, relationships, error }: {
  visibility: Visibility | null
  onVisibility: (visibility: Visibility) => void
  invitees: string[]
  onInvitees: (usernames: string[]) => void
  relationships: FriendRelationship[] | undefined
  error: string
}) {
  const friends = relationships?.filter(item => item.status === 'accepted')
  return <div className="rs-field rs-wide rs-audience">
    <label className="rs-field">Visibility
      <select required value={visibility ?? ''} onChange={event => onVisibility(event.target.value as Visibility)}>
        {visibility === null && <option value="" disabled>Choose who can join</option>}
        <option value="public">Public</option>
        <option value="invite_only">Invite only</option>
      </select>
    </label>
    {visibility === 'invite_only' && <fieldset className="rs-invitees">
      <legend>Invite friends</legend>
      {error ? <p className="rs-error" role="alert">{error}</p>
        : !friends ? <p role="status">Loading friends…</p>
        : friends.length === 0 ? <p className="rs-muted">Accept a friend request to add someone to this list.</p>
        : friends.map(friend => <label key={friend.username}>
          <input type="checkbox" checked={invitees.includes(friend.username)} onChange={event =>
            onInvitees(event.target.checked ? [...invitees, friend.username] : invitees.filter(id => id !== friend.username))} />
          {friend.name} (@{friend.username})
        </label>)}
    </fieldset>}
  </div>
}
