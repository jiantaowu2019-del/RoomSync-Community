import { useEffect, useRef, useState } from 'react'
import { ApiError, message, request, type Inbox, type InboxSkillTask, type InboxTask, type InboxUpdate } from './api'
import { SkillTerms } from './skillExchange'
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

type SkillDecision = 'accepted' | 'declined'

function SkillRequestCard({ item, busy, saving, onOpen, decide }: {
  item: InboxSkillTask; busy: boolean; saving: boolean; onOpen: () => void; decide: (status: SkillDecision) => void
}) {
  const titleId = 'skill-request-title-' + item.id
  return <article className="rs-panel rs-skill-request-card" aria-labelledby={titleId}>
    <h3 id={titleId}>Skill exchange request from <bdi>{item.title}</bdi></h3>
    <p className="rs-card-meta">@{item.sender_id}</p>
    <div className="rs-skill-request-listing">
      <h4>Original listing</h4>
      {item.listing ? <>
        <SkillTerms teach={item.listing.teach} learn={item.listing.learn} />
        <p className="rs-member-text" dir="auto">{item.listing.description}</p>
      </> : <p className="rs-muted">Listing unavailable.</p>}
    </div>
    <div>
      <h4>Private proposal</h4>
      <p className="rs-member-text" dir="auto">{item.proposal}</p>
    </div>
    <div className="rs-actions">
      <Button style="rs-primary" disabled={busy} onClick={() => decide('accepted')}>Accept request</Button>
      <Button disabled={busy} onClick={() => decide('declined')}>Decline request</Button>
      <button type="button" className="rs-button" id={'inbox-item-' + inboxKey(item)}
        disabled={busy} onClick={onOpen}>View request details</button>
    </div>
    {saving && <p role="status">Saving decision…</p>}
  </article>
}

export function InboxView({ data, busy, failed, returnKey, openUpdate, onTask, onUpdate, onActivity, onSkillTaskResolved }: {
  data?: Inbox; busy: boolean; failed: boolean; returnKey: string | null; openUpdate?: number
  onTask: (item: InboxTask) => void; onUpdate: (item: InboxUpdate) => void; onActivity: (id: string) => void
  onSkillTaskResolved: (id: string) => void
}) {
  const [savingSkill, setSavingSkill] = useState<string>()
  const [skillFeedback, setSkillFeedback] = useState<{ text: string; error?: boolean }>()
  const pendingSkill = useRef(false)
  const todoHeading = useRef<HTMLHeadingElement>(null)
  const ready = !!data
  const itemExists = !!data && [...data.todo, ...data.updates].some(item => inboxKey(item) === returnKey)
  useEffect(() => {
    if (ready && returnKey) {
      (document.getElementById('inbox-item-' + returnKey) ?? document.getElementById('inbox-start'))?.focus()
    }
  }, [ready, returnKey, itemExists])

  function completeSkillTask(id: string) {
    const card = document.getElementById('skill-request-title-' + id)?.closest('article')
    if (document.activeElement === document.body || card?.contains(document.activeElement)) todoHeading.current?.focus()
    onSkillTaskResolved(id)
  }

  async function decideSkill(id: string, status: SkillDecision) {
    if (pendingSkill.current) return
    pendingSkill.current = true
    setSavingSkill(id)
    setSkillFeedback(undefined)
    try {
      await request('skill-requests/' + id + '/status', 'PUT', { status })
      completeSkillTask(id)
      setSkillFeedback({ text: status === 'accepted' ? 'Exchange request accepted.' : 'Exchange request declined.' })
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 409 || failure.status === 404)) completeSkillTask(id)
      setSkillFeedback({ text: message(failure), error: true })
    } finally {
      pendingSkill.current = false
      setSavingSkill(undefined)
    }
  }

  return <>
    <div id="inbox-start" tabIndex={-1}><Heading title="Inbox" /></div>
    {data ? <div className="rs-inbox">
      <section className="rs-panel rs-inbox-section" data-inbox="todo" aria-labelledby="inbox-todo">
        <header><h2 id="inbox-todo" tabIndex={-1} ref={todoHeading}>To Do</h2>
          <span className="rs-inbox-count">{data.counts.todo} pending</span></header>
        {skillFeedback && <p className={skillFeedback.error ? 'rs-error' : 'rs-notice'}
          role={skillFeedback.error ? 'alert' : 'status'}>{skillFeedback.text}</p>}
        {data.todo.length ? <ul className="rs-update-list">{data.todo.map(item => <li key={inboxKey(item)}>
          {item.kind === 'skill_request' ? <SkillRequestCard item={item} busy={busy || !!savingSkill}
            saving={savingSkill === item.id} onOpen={() => onTask(item)} decide={status => void decideSkill(item.id, status)} />
            : <button type="button" className="rs-button rs-update" id={'inbox-item-' + inboxKey(item)}
            disabled={busy} onClick={() => onTask(item)}>
            <span><strong>{item.title}</strong><span className="rs-card-meta">
              {item.kind === 'friend_request' ? 'Friend request · @' + item.sender_id
                : item.kind === 'waitlist_confirmation' ? 'Confirm new waitlist schedule' : 'Activity invitation'}
            </span></span>
            <span className="rs-inbox-count">Review</span>
          </button>}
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
