import { useEffect } from 'react'
import type { Inbox, InboxTask, InboxUpdate } from './api'
import { Button, Changes, Heading, labels } from './views'

export const inboxKey = (item: InboxTask | InboxUpdate) => `${item.kind}-${item.id}`

function updateLabel(update: InboxUpdate) {
  if (update.kind === 'schedule') return update.changes.map(change => labels[change.field]).join(' and ') + ' changed'
  if (update.kind === 'cancellation') return 'Activity cancelled by organizer'
  if (update.kind === 'publication') return 'Activity published from a post you follow'
  if (update.kind === 'waitlist_promotion') return 'You’re registered from the waitlist'
  if (update.kind === 'skill_response') return update.status === 'accepted' ? 'Exchange request accepted' : 'Exchange request declined'
  if (update.reply_withdrawn) return 'Reply withdrawn'
  if (update.kind === 'local_reply' && update.reply_hidden) return 'Reply unavailable'
  return update.kind === 'reply' ? 'Reply to your question' : 'Reply to your local post'
}

export function InboxView({ data, busy, failed, returnKey, openUpdate, onTask, onUpdate, onActivity }: {
  data?: Inbox; busy: boolean; failed: boolean; returnKey: string | null; openUpdate?: number
  onTask: (item: InboxTask) => void; onUpdate: (item: InboxUpdate) => void; onActivity: (id: string) => void
}) {
  const ready = !!data
  const itemExists = !!data && [...data.todo, ...data.updates].some(item => inboxKey(item) === returnKey)
  useEffect(() => {
    if (ready && returnKey) {
      (document.getElementById('inbox-item-' + returnKey) ?? document.getElementById('inbox-start'))?.focus()
    }
  }, [ready, returnKey, itemExists])

  return <>
    <div id="inbox-start" tabIndex={-1}><Heading title="Inbox" /></div>
    {data ? <div className="rs-inbox">
      <section className="rs-panel rs-inbox-section" data-inbox="todo" aria-labelledby="inbox-todo">
        <header><h2 id="inbox-todo">To Do</h2><span className="rs-inbox-count">{data.counts.todo} pending</span></header>
        {data.todo.length ? <ul className="rs-update-list">{data.todo.map(item => <li key={inboxKey(item)}>
          <button type="button" className="rs-button rs-update" id={'inbox-item-' + inboxKey(item)}
            disabled={busy} onClick={() => onTask(item)}>
            <span><strong>{item.title}</strong><span className="rs-card-meta">
              {item.kind === 'friend_request' ? 'Friend request · @' + item.sender_id
                : item.kind === 'skill_request' ? 'Skill exchange request'
                  : item.kind === 'waitlist_confirmation' ? 'Confirm new waitlist schedule' : 'Activity invitation'}
            </span></span>
            <span className="rs-inbox-count">Review</span>
          </button>
        </li>)}</ul> : <p className="rs-muted">No pending actions.</p>}
      </section>
      <section className="rs-panel rs-inbox-section" data-inbox="updates" aria-labelledby="inbox-updates">
        <header><h2 id="inbox-updates">Updates</h2><span className="rs-inbox-count">{data.counts.unread} unread</span></header>
        {data.updates.length ? <ul className="rs-update-list">{data.updates.map(update => <li key={inboxKey(update)}>
          <button type="button" className="rs-button rs-update" id={'inbox-item-' + inboxKey(update)}
            disabled={busy} onClick={() => onUpdate(update)}
            aria-expanded={update.kind === 'schedule' ? openUpdate === update.id : undefined}
            aria-controls={update.kind === 'schedule' ? `rs-update-${update.id}` : undefined}>
            <span><strong>{update.kind === 'local_reply' ? update.author ?? 'Local post reply' : update.title}</strong>
              <span className="rs-card-meta">{updateLabel(update)}</span>
            </span>
            <span className={update.read_at ? 'rs-chip' : 'rs-inbox-count'}>{update.read_at ? 'Read' : 'Unread'}</span>
          </button>
          {update.kind === 'schedule' && <section hidden={openUpdate !== update.id} id={`rs-update-${update.id}`}
            className="rs-panel rs-change-preview" aria-label="Schedule update details">
            <Changes changes={update.changes} />
            <div className="rs-actions"><Button style="rs-primary" onClick={() => onActivity(update.activity_id)}>View activity</Button></div>
          </section>}
        </li>)}</ul> : <p className="rs-muted">No updates yet.</p>}
      </section>
    </div> : !failed && <p role="status">Loading Inbox…</p>}
  </>
}
