import { useEffect, useRef, useState } from 'react'
import { message, request, type LocalPost, type LocalThread, type RegionState } from './api'
import { canWithdraw, ContentEditor, PostHeader, useWithdrawalClock } from './coordination'
import { RegionPicker } from './regions'
import { ReportControl } from './reports'
import { Button, Heading, time } from './views'

const unavailableText = (kind: 'Post' | 'Reply', withdrawn: boolean) => kind + (withdrawn ? ' withdrawn' : ' unavailable')

export function LocalPosts({ states, state, county, open }: {
  states: RegionState[]; state: string; county: string; open: (id: string) => void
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

  useEffect(() => {
    if (!scope) return
    let current = true
    setError('')
    request<LocalPost[]>('local-posts?' + scope).then(result => {
      if (current) setList({ key: scope, posts: result })
    }, failure => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [scope, retry])

  function startPost() {
    setPostState(state)
    setPostCounty(county)
    setComposeError('')
    setComposing(true)
  }

  async function submit(body: string) {
    if (pending.current) return false
    if (!postCounty) {
      setComposeError('Choose a county for this post.')
      return false
    }
    pending.current = true
    setBusy(true)
    setComposeError('')
    try {
      const post = await request<LocalThread>('local-posts', 'POST', { county_id: postCounty, body })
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
      <h2 id="local-posts-heading">Local Posts</h2>
      {!composing && <Button style="rs-primary" onClick={startPost}>New local post</Button>}
    </div>
    {composing && <section className="rs-panel rs-local-composer" aria-labelledby="compose-post-heading">
      <h2 id="compose-post-heading">New local post</h2>
      <div className="rs-region-filter">
        <RegionPicker states={states} stateId={postState} countyId={postCounty}
          onState={id => { setPostState(id); setPostCounty(''); setComposeError('') }}
          onCounty={id => { setPostCounty(id); setComposeError('') }} />
      </div>
      {composeError && <p className="rs-error" role="alert">{composeError}</p>}
      <ContentEditor label="Post text" submitLabel="Publish post" busy={busy}
        save={submit} close={() => setComposing(false)} />
    </section>}
    {!scope ? <p className="rs-panel rs-empty">Choose a state or county to browse local posts.</p>
      : error ? <div className="rs-panel rs-actions"><p className="rs-error" role="alert">{error}</p>
        <Button onClick={() => setRetry(value => value + 1)}>Retry local posts</Button></div>
      : !posts ? <p role="status">Loading local posts…</p>
      : posts.length ? <div className="rs-local-posts">{posts.map(post => (
        <a key={post.id} className="rs-panel rs-local-post" href={`#/posts/${post.id}`}>
          <span className={post.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">{post.body ?? unavailableText('Post', post.withdrawn)}</span>
          <span className="rs-card-meta">{post.author} · {post.region_name} · {time(post.created_at)}</span>
          <span className="rs-card-meta">{post.reply_count} {post.reply_count === 1 ? 'reply' : 'replies'}
            {post.activity_id ? ' · Activity published' : ''}</span>
        </a>
      ))}</div> : <p className="rs-panel rs-empty">{county ? 'No posts in this county yet.' : 'No posts in this state yet.'}</p>}
  </section>
}

export function LocalPostDetail({ id, back, createActivity, viewActivity, replyTarget, fromInbox }: {
  id: string; back: () => void; createActivity: (post: LocalPost) => void; viewActivity: (id: string) => void
  replyTarget?: string; fromInbox: boolean
}) {
  const endpoint = 'local-posts/' + id
  const [post, setPost] = useState<LocalThread>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const pendingReply = useRef<{ body: string; key: string } | undefined>(undefined)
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
  useEffect(() => {
    if (ready && replyTarget) {
      (document.getElementById(replyTarget) ?? document.getElementById('local-replies-heading'))?.focus()
    }
  }, [ready, replyTarget, hasReply])

  async function write(suffix: string, method: 'POST' | 'PUT' | 'DELETE', success: string, body?: string, key?: string) {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setPost(await request<LocalThread>(endpoint + suffix, method, body === undefined ? undefined : { body },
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
    const saved = await write('/replies', 'POST', 'Reply posted.', body, pendingReply.current.key)
    if (saved) pendingReply.current = undefined
    return saved
  }

  return <>
    <Button style="rs-back" onClick={back}>{fromInbox ? '← Back to Inbox' : '← Back to Local Posts'}</Button>
    {notice && <p className="rs-notice" role="status">{notice}</p>}
    {error && <p className="rs-error" role="alert">{error}</p>}
    {!post ? (error ? <Button onClick={() => setRetry(value => value + 1)}>Retry post</Button>
      : <p role="status">Loading local post…</p>) : <>
      <Heading title="Local post">{post.region_name}</Heading>
      <article className="rs-panel rs-local-post">
        <PostHeader post={post} />
        <p className={post.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">{post.body ?? unavailableText('Post', post.withdrawn)}</p>
        <div className="rs-actions">
          {post.activity_id ? <Button style="rs-primary" onClick={() => viewActivity(post.activity_id!)}>View Activity</Button>
            : post.is_author && post.body !== null && <Button style="rs-primary" disabled={busy}
              onClick={() => createActivity(post)}>Create Activity</Button>}
          {post.subscribed ? <Button disabled={busy} onClick={() => void write('/subscription', 'DELETE', 'Notifications turned off.')}>Stop notifications</Button>
            : !post.is_author && !post.activity_id && post.body !== null &&
              <Button disabled={busy} onClick={() => void write('/subscription', 'PUT', 'You’ll get an Inbox update when an activity is published.')}>Notify me when an activity is published</Button>}
          {canWithdraw(post) && <Button style="rs-danger" disabled={busy}
            onClick={() => void write('', 'DELETE', 'Post withdrawn.')}>Withdraw post</Button>}
        </div>
        {post.body !== null && <ReportControl postId={id} />}
      </article>
      <section className="rs-panel rs-discussion rs-description" aria-labelledby="local-replies-heading">
        <h2 id="local-replies-heading" tabIndex={-1}>Replies</h2>
        {replyTarget && !hasReply && <p className="rs-muted">This reply is no longer available.</p>}
        {post.replies.length ? <ul className="rs-replies" aria-label="Local post replies">
          {post.replies.map(reply => <li key={reply.id} id={'reply-' + reply.id} tabIndex={-1}
            data-target={replyTarget === 'reply-' + reply.id || undefined}>
            <PostHeader post={reply} />
            <p className={reply.body === null ? 'rs-muted' : 'rs-member-text'} dir="auto">{reply.body ?? unavailableText('Reply', reply.withdrawn)}</p>
            {reply.body !== null && <ReportControl postId={id} replyId={reply.id} />}
            {canWithdraw(reply) && <Button style="rs-danger" disabled={busy}
              onClick={() => void write('/replies/' + reply.id, 'DELETE', 'Reply withdrawn.')}>Withdraw reply</Button>}
          </li>)}
        </ul> : <p className="rs-muted">No replies yet.</p>}
        {post.body !== null && <ContentEditor label="Your reply" submitLabel="Post reply" busy={busy}
          save={sendReply} />}
      </section>
    </>}
  </>
}
