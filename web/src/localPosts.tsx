import { useEffect, useRef, useState } from 'react'
import { message, request, type LocalPost, type LocalReply, type LocalThread, type RegionState } from './api'
import { canWithdraw, ContentEditor, PostHeader, useWithdrawalClock } from './coordination'
import { RegionPicker } from './regions'
import { ReportControl } from './reports'
import { Button, Heading, time } from './views'

const unavailableText = (kind: 'Post' | 'Reply', withdrawn: boolean) => kind + (withdrawn ? ' withdrawn' : ' unavailable')

export function LocalPosts({ states, state, county, open, questions = false }: {
  states: RegionState[]; state: string; county: string; open: (id: string) => void; questions?: boolean
}) {
  const [list, setList] = useState<{ key: string; posts: LocalPost[] }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [composing, setComposing] = useState(false)
  const [postState, setPostState] = useState('')
  const [postCounty, setPostCounty] = useState('')
  const [composeError, setComposeError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const scope = county ? 'county_id=' + encodeURIComponent(county) : state ? 'state_id=' + encodeURIComponent(state) : ''
  const posts = list?.key === scope ? list.posts : undefined
  const heading = questions ? 'Neighborhood Help' : 'Local Posts'
  const composeLabel = questions ? 'Ask a question' : 'New local post'
  const feedLabel = questions ? 'questions' : 'local posts'

  useEffect(() => {
    if (!scope) return
    let current = true
    setError('')
    request<LocalPost[]>('local-posts?' + scope + (questions ? '&post_kind=question' : '')).then(result => {
      if (current) setList({ key: scope, posts: result })
    }, failure => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [scope, retry, questions])

  function startPost() {
    setPostState(state)
    setPostCounty(county)
    setComposeError('')
    setComposing(true)
  }

  async function submit(body: string) {
    if (pending.current) return false
    if (!postCounty) {
      setComposeError(questions ? 'Choose a county for this question.' : 'Choose a county for this post.')
      return false
    }
    pending.current = true
    setBusy(true)
    setComposeError('')
    try {
      const post = await request<LocalThread>('local-posts', 'POST', {
        county_id: postCounty, body, post_kind: questions ? 'question' : 'general',
      })
      open(post.id)
      return true
    } catch (failure) {
      setComposeError(message(failure))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <section className="rs-local-feed" aria-labelledby="local-posts-heading">
    <div className="rs-section-title">
      <h2 id="local-posts-heading">{heading}</h2>
      {!composing && <Button style="rs-primary" onClick={startPost}>{composeLabel}</Button>}
    </div>
    {composing && <section className="rs-panel rs-local-composer" aria-labelledby="compose-post-heading">
      <h2 id="compose-post-heading">{composeLabel}</h2>
      <div className="rs-region-filter">
        <RegionPicker states={states} stateId={postState} countyId={postCounty}
          onState={id => { setPostState(id); setPostCounty(''); setComposeError('') }}
          onCounty={id => { setPostCounty(id); setComposeError('') }} />
      </div>
      {composeError && <p className="rs-error" role="alert">{composeError}</p>}
      <ContentEditor label={questions ? 'Your question' : 'Post text'}
        submitLabel={questions ? 'Publish question' : 'Publish post'} busy={busy}
        save={submit} close={() => setComposing(false)} />
    </section>}
    {!scope ? <p className="rs-panel rs-empty">Choose a state or county to browse {feedLabel}.</p>
      : error ? <div className="rs-panel rs-actions"><p className="rs-error" role="alert">{error}</p>
        <Button onClick={() => setRetry(value => value + 1)}>Retry {feedLabel}</Button></div>
      : !posts ? <p role="status">Loading {feedLabel}…</p>
      : posts.length ? <div className="rs-local-posts">{posts.map(post => (
        <a key={post.id} className="rs-panel rs-local-post" href={`#/${questions ? 'help' : 'posts'}/${post.id}`}>
          {questions && post.body !== null && <span className="rs-chip">{post.accepted_reply_id ? 'Solved' : 'Open'}</span>}
          <span className={post.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">{post.body ?? unavailableText('Post', post.withdrawn)}</span>
          <span className="rs-card-meta">{post.author} · {post.region_name} · {time(post.created_at)}</span>
          <span className="rs-card-meta">{post.reply_count} {post.reply_count === 1 ? 'reply' : 'replies'}
            {post.activity_id ? ' · Activity published' : ''}</span>
        </a>
      ))}</div> : <p className="rs-panel rs-empty">No {questions ? 'questions' : 'posts'} in this {county ? 'county' : 'state'} yet.</p>}
  </section>
}

export function LocalPostDetail({ id, back, createActivity, viewActivity, replyTarget, fromInbox, help }: {
  id: string; back: (question: boolean) => void; createActivity: (post: LocalPost) => void; viewActivity: (id: string) => void
  replyTarget?: string; fromInbox: boolean; help: boolean
}) {
  const endpoint = 'local-posts/' + id
  const [post, setPost] = useState<LocalThread>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const pendingReply = useRef<{ body: string; key: string } | undefined>(undefined)
  const isQuestion = post ? post.post_kind === 'question' : help
  useWithdrawalClock(post ? [post, ...post.replies] : [])

  useEffect(() => {
    let current = true
    setError('')
    request<LocalThread>(endpoint).then(result => { if (current) setPost(result) },
      failure => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [endpoint, retry])

  const ready = !!post
  const hasReply = post?.replies.some(reply => 'reply-' + reply.id === replyTarget)
  const accepted = post?.post_kind === 'question' && post.body !== null
    ? post.replies.find(reply => reply.id === post.accepted_reply_id && reply.body !== null) : undefined
  const remainingReplies = post?.replies.filter(reply => reply.id !== accepted?.id) ?? []
  const targetIsAccepted = !!accepted && 'reply-' + accepted.id === replyTarget
  useEffect(() => {
    if (ready && replyTarget) {
      (document.getElementById(replyTarget) ?? document.getElementById('local-replies-heading'))?.focus()
    }
  }, [ready, replyTarget, hasReply, targetIsAccepted])

  async function write(suffix: string, method: 'POST' | 'PUT' | 'DELETE', success: string,
    data?: { body: string } | { reply_id: number | null }, key?: string) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setPost(await request<LocalThread>(endpoint + suffix, method, data,
        key ? { 'Idempotency-Key': key } : undefined))
      setNotice(success)
      return true
    } catch (failure) {
      setError(message(failure))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function sendReply(body: string) {
    if (pendingReply.current?.body !== body) pendingReply.current = { body, key: crypto.randomUUID() }
    const saved = await write('/replies', 'POST', 'Reply posted.', { body }, pendingReply.current.key)
    if (saved) pendingReply.current = undefined
    return saved
  }

  function renderReply(reply: LocalReply) {
    return <li key={reply.id} id={'reply-' + reply.id} tabIndex={-1}
      data-target={replyTarget === 'reply-' + reply.id || undefined}>
      <PostHeader post={reply} />
      {accepted?.id === reply.id && <span className="rs-chip" data-tone="joined">Accepted answer</span>}
      <p className={reply.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">
        {reply.body ?? unavailableText('Reply', reply.withdrawn)}
      </p>
      {isQuestion && post?.is_author && post.body !== null && reply.body !== null && !accepted &&
        <Button style="rs-primary" disabled={busy}
          onClick={() => void write('/accepted-reply', 'PUT', 'Answer accepted.', { reply_id: reply.id })}>Accept answer</Button>}
      {reply.body !== null && <ReportControl postId={id} replyId={reply.id} />}
      {canWithdraw(reply) && <Button style="rs-danger" disabled={busy}
        onClick={() => void write('/replies/' + reply.id, 'DELETE', 'Reply withdrawn.')}>Withdraw reply</Button>}
    </li>
  }

  return <>
    <Button style="rs-back" onClick={() => back(isQuestion)}>
      {fromInbox ? '← Back to Inbox' : isQuestion ? '← Back to Neighborhood Help' : '← Back to Local Posts'}
    </Button>
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {error && <p className="rs-error" role="alert">{error}</p>}
    {!post ? (error ? <Button onClick={() => setRetry(value => value + 1)}>Retry post</Button>
      : <p role="status">Loading local post…</p>) : <>
      <Heading title={isQuestion ? 'Question' : 'Local post'}>{post.region_name}</Heading>
      <article className="rs-panel rs-local-post">
        <PostHeader post={post} />
        {isQuestion && post.body !== null && <span className="rs-chip">{accepted ? 'Solved' : 'Open'}</span>}
        <p className={post.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">{post.body ?? unavailableText('Post', post.withdrawn)}</p>
        <div className="rs-actions">
          {post.activity_id ? <Button style="rs-primary" onClick={() => viewActivity(post.activity_id!)}>View Activity</Button>
            : !isQuestion && post.is_author && post.body !== null && <Button style="rs-primary" disabled={busy}
              onClick={() => createActivity(post)}>Create Activity</Button>}
          {post.subscribed ? <Button disabled={busy} onClick={() => void write('/subscription', 'DELETE', 'Notifications turned off.')}>Stop notifications</Button>
            : !isQuestion && !post.is_author && !post.activity_id && post.body !== null &&
              <Button disabled={busy} onClick={() => void write('/subscription', 'PUT', 'You’ll get an Inbox update when an activity is published.')}>Notify me when an activity is published</Button>}
          {post.is_author && post.accepted_reply_id !== null && <Button disabled={busy}
            onClick={() => void write('/accepted-reply', 'PUT', 'Question reopened.', { reply_id: null })}>Reopen question</Button>}
          {canWithdraw(post) && <Button style="rs-danger" disabled={busy}
            onClick={() => void write('', 'DELETE', 'Post withdrawn.')}>Withdraw post</Button>}
        </div>
        {post.body !== null && <ReportControl postId={id} />}
      </article>
      {accepted && <section className="rs-panel rs-discussion rs-accepted-answer" aria-label="Accepted answer">
        <ul className="rs-replies">{renderReply(accepted)}</ul>
      </section>}
      <section className="rs-panel rs-discussion rs-description" aria-labelledby="local-replies-heading">
        <h2 id="local-replies-heading" tabIndex={-1}>Replies</h2>
        {replyTarget && !hasReply && <p className="rs-muted">This reply is no longer available.</p>}
        {remainingReplies.length ? <ul className="rs-replies" aria-label="Local post replies">
          {remainingReplies.map(renderReply)}
        </ul> : <p className="rs-muted">{accepted ? 'No other replies yet.' : 'No replies yet.'}</p>}
        {post.body !== null && <ContentEditor label="Your reply" submitLabel="Post reply" busy={busy}
          save={sendReply} />}
      </section>
    </>}
  </>
}
