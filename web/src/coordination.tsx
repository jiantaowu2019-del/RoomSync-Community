import { Pin } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { message, request, type Activity, type Coordination, type DiscussionText } from './api'
import { Button, time } from './views'

export function ContentEditor({ label, initial = '', limit = 1200, submitLabel, busy, save, close }: {
  label: string; initial?: string; limit?: number; submitLabel: string; busy: boolean
  save: (body: string) => Promise<boolean>; close?: () => void
}) {
  const [body, setBody] = useState(initial)
  const [error, setError] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const errorId = useId()
  const opensOnDemand = !!close
  useEffect(() => { if (opensOnDemand) input.current?.focus() }, [opensOnDemand])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!body.trim()) {
      setError('Enter text before submitting.')
      input.current?.focus()
      return
    }
    if (await save(body)) setBody('')
  }
  return <form className="rs-content-editor" onSubmit={submit}>
    <label className="rs-field">{label}
      <textarea ref={input} value={body} maxLength={limit} rows={2} aria-required="true"
        aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        onChange={event => { setBody(event.target.value); setError('') }} />
    </label>
    {error && <p className="rs-error" id={errorId} role="alert">{error}</p>}
    <div className="rs-actions">
      <Button type="submit" style="rs-primary" disabled={busy}>{submitLabel}</Button>
      {close && <Button onClick={close} disabled={busy}>Cancel</Button>}
    </div>
  </form>
}

export function PostHeader({ post }: { post: DiscussionText & { organizer?: boolean } }) {
  return <header className="rs-post-meta">
    <strong dir="auto">{post.author}</strong>
    {post.organizer && <span className="rs-chip" data-tone="open">Organizer</span>}
    <time className="rs-muted" dateTime={post.created_at}>{time(post.created_at)}</time>
  </header>
}

export const canWithdraw = (post: DiscussionText) => !!post.withdraw_until && Date.parse(post.withdraw_until) > Date.now()

export function useWithdrawalClock(posts: DiscussionText[]) {
  const [, tick] = useState(0)
  const deadlines = posts.flatMap(post => canWithdraw(post) ? [Date.parse(post.withdraw_until!)] : [])
  const nextDeadline = Math.min(...deadlines)
  useEffect(() => {
    if (!Number.isFinite(nextDeadline)) return
    const timer = window.setTimeout(() => tick(value => value + 1), Math.max(1, nextDeadline - Date.now() + 1))
    return () => window.clearTimeout(timer)
  }, [nextDeadline])
}

export function CoordinationPanels({ activity, host, questionId }: {
  activity: Activity; host: boolean; questionId?: number
}) {
  const path = 'activities/' + activity.id + '/'
  const [board, setBoard] = useState<Coordination>()
  const [editingPin, setEditingPin] = useState(false)
  const [replyTo, setReplyTo] = useState<number>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const version = useRef(0)
  const pending = useRef(false)
  const target = useRef<HTMLElement>(null)
  const focusedQuestion = useRef<number | undefined>(undefined)
  const pinAction = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    async function load() {
      if (pending.current) return
      const loadVersion = ++version.current
      try {
        const next = await request<Coordination>(path + 'coordination')
        if (live && loadVersion === version.current) setBoard(next)
      } catch (error) {
        if (live && loadVersion === version.current) setError(message(error))
      }
    }
    void load()
    window.addEventListener('focus', load)
    return () => { live = false; window.removeEventListener('focus', load) }
  }, [path, refresh])

  useWithdrawalClock(board?.questions.flatMap(question => [question, ...question.replies]) ?? [])

  useEffect(() => {
    if (questionId === undefined) focusedQuestion.current = undefined
    if (target.current && focusedQuestion.current !== questionId) {
      focusedQuestion.current = questionId
      target.current.focus({ preventScroll: true })
      target.current.scrollIntoView({ block: 'start' })
    }
  }, [board, questionId])

  async function write(endpoint: string, method: string, success: string, body?: string) {
    if (pending.current) return false
    pending.current = true
    ++version.current
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setBoard(await request<Coordination>(path + endpoint, method, body === undefined ? undefined : { body }))
      setNotice(success)
      return true
    } catch (error) {
      setError(message(error))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function closePin() {
    setEditingPin(false)
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) pinAction.current?.querySelector('button')?.focus()
    })
  }

  function closeReply(id: number) {
    setReplyTo(undefined)
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        document.getElementById('question-' + id)?.focus({ preventScroll: true })
      }
    })
  }

  return <div className="rs-coordination">
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {error && <p className="rs-error rs-feedback" role="alert">{error}</p>}
    {!board && (error ? <Button onClick={() => { setError(''); setRefresh(value => value + 1) }}>Retry discussion</Button>
      : <p className="rs-muted" role="status">Loading activity discussion…</p>)}
    {board && <>
      <section className="rs-panel rs-pinned-note" aria-labelledby="pinned-note-title">
        <div className="rs-coordination-header">
          <h2 id="pinned-note-title"><Pin aria-hidden="true" size={16} /> Pinned note</h2>
          {host && !activity.cancelled && !editingPin && <div ref={pinAction}>
            <Button onClick={() => setEditingPin(true)}>{board.pinned_note ? 'Edit pinned note' : 'Add pinned note'}</Button>
          </div>}
        </div>
        {editingPin && !activity.cancelled
          ? <>
            <ContentEditor label="Pinned note text" initial={board.pinned_note ?? ''} limit={600}
              submitLabel="Save pinned note" busy={busy} close={closePin} save={async body => {
                const saved = await write('pinned-note', 'PUT', 'Pinned note saved.', body)
                if (saved) closePin()
                return saved
              }} />
            {board.pinned_note && <Button style="rs-danger" disabled={busy} onClick={async () => {
              if (await write('pinned-note', 'DELETE', 'Pinned note removed.')) closePin()
            }}>Remove pinned note</Button>}
          </>
          : <p className="rs-member-text" dir="auto">{board.pinned_note ?? 'No pinned note yet.'}</p>}
      </section>
      <section className="rs-panel rs-discussion" aria-labelledby="discussion-title">
        <h2 id="discussion-title">Discussion</h2>
        {activity.cancelled && <p className="rs-muted">This activity is cancelled. The discussion is read-only.</p>}
        {!board.questions.length && <p className="rs-muted">No questions yet.</p>}
        {board.questions.map(question => <article key={question.id} id={`question-${question.id}`}
          ref={questionId === question.id ? target : undefined} data-target={questionId === question.id || undefined}
          tabIndex={-1} className="rs-question" aria-label={`Question from ${question.author}`}>
          <PostHeader post={question} />
          <p className={question.withdrawn ? 'rs-muted' : 'rs-member-text'} dir="auto">
            {question.withdrawn ? 'Question withdrawn' : question.body}
          </p>
          {question.replies.length > 0 && <ul className="rs-replies" aria-label="Replies">
            {question.replies.map(reply => <li key={reply.id}>
              <PostHeader post={reply} />
              <p className={reply.withdrawn ? 'rs-muted' : 'rs-member-text'} dir="auto">
                {reply.withdrawn ? 'Reply withdrawn' : reply.body}
              </p>
              {canWithdraw(reply) && !activity.cancelled && <Button style="rs-danger" disabled={busy}
                onClick={() => void write(`questions/${question.id}/replies/${reply.id}`, 'DELETE', 'Reply withdrawn.')}>
                Withdraw reply
              </Button>}
            </li>)}
          </ul>}
          {!activity.cancelled && !question.withdrawn && (replyTo === question.id
            ? <ContentEditor label="Your reply" submitLabel="Post reply" busy={busy}
              close={() => closeReply(question.id)} save={async body => {
                const saved = await write(`questions/${question.id}/replies`, 'POST', 'Reply posted.', body)
                if (saved) closeReply(question.id)
                return saved
              }} />
            : <div className="rs-actions">
              <Button disabled={busy} onClick={() => setReplyTo(question.id)}>Reply</Button>
              {canWithdraw(question) && <Button style="rs-danger" disabled={busy}
                onClick={() => void write(`questions/${question.id}`, 'DELETE', 'Question withdrawn.')}>
                Withdraw question
              </Button>}
            </div>)}
        </article>)}
        {!activity.cancelled && <ContentEditor label="Your question" submitLabel="Post question" busy={busy}
          save={body => write('questions', 'POST', 'Question posted.', body)} />}
      </section>
    </>}
  </div>
}
