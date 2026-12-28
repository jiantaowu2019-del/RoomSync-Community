import { useEffect, useState, type FormEvent } from 'react'
import { ApiError, message, request, type Member } from './api'
import { Button, Heading } from './views'

type Registration = { member: Member; return_activity_id: string | null }

export function readAccountInvitation() {
  const match = /^#\/account-invite(?:\/(.*))?$/.exec(window.location.hash)
  return match ? match[1] ?? '' : null
}

export function finishRegistration(activityId: string | null) {
  const hash = activityId && /^[a-z0-9]{1,64}$/.test(activityId) ? '#/discover/' + activityId : '#/discover'
  window.history.replaceState(null, '', '/' + hash)
}

export function AuthEntry({ invitation, onLogin, onRegister, onLeaveInvitation }: {
  invitation: string | null
  onLogin: (member: Member) => void
  onRegister: (result: Registration) => void
  onLeaveInvitation: () => void
}) {
  const [signingUp, setSigningUp] = useState(false)
  const [demos, setDemos] = useState<Member[]>([])
  const [username, setUsername] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [check, setCheck] = useState<'loading' | 'valid' | 'unavailable' | 'error'>('loading')
  const [retry, setRetry] = useState(0)
  const registering = signingUp || invitation !== null

  useEffect(() => {
    if (registering) return
    let live = true
    request<Member[]>('auth/options').then(items => { if (live) setDemos(items) }, () => {})
    return () => { live = false }
  }, [registering])

  useEffect(() => {
    if (invitation === null) return
    if (!/^[A-Za-z0-9_-]{43}$/.test(invitation)) {
      setCheck('unavailable')
      return
    }
    let live = true
    setCheck('loading')
    request('account-invitations/validate', 'POST', { token: invitation }).then(
      () => { if (live) setCheck('valid') },
      error => { if (live) setCheck(error instanceof ApiError && error.status === 410 ? 'unavailable' : 'error') },
    )
    return () => { live = false }
  }, [invitation, retry])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      if (registering) {
        const [path] = window.location.hash.split('?', 1)
        const activityId = /^#\/(?:discover|mine|updates|inbox)\/([a-z0-9]{1,64})(?:\/question-[1-9][0-9]*)?$/.exec(path)?.[1]
        onRegister(await request<Registration>('accounts', 'POST', {
          username, name: fields.get('name'), password: fields.get('password'),
          return_activity_id: invitation === null ? activityId : undefined,
          invitation_token: invitation ?? undefined,
        }))
      } else {
        onLogin(await request<Member>('session', 'POST', { account: username, password: fields.get('password') }))
      }
    } catch (error) {
      if (invitation !== null && error instanceof ApiError && error.status === 410) setCheck('unavailable')
      else setError(message(error))
    } finally { setBusy(false) }
  }

  function switchForm(signUp: boolean) {
    setError('')
    setSigningUp(signUp)
    if (invitation !== null) onLeaveInvitation()
  }

  return <main className="rs-main rs-login">
    <AuthBrand />
    <Heading title={registering ? 'Create your Community account' : 'Sign in'} />
    {invitation !== null && check !== 'valid' ? <section className="rs-panel rs-auth-panel">
      {check === 'loading' && <p role="status">Checking your account invitation…</p>}
      {check === 'error' && <>
        <p className="rs-error" role="alert">Unable to check the invitation. Try again.</p>
        <Button onClick={() => setRetry(value => value + 1)}>Retry invitation</Button>
      </>}
      {check === 'unavailable' && <>
        <p className="rs-error" role="alert">This account invitation is invalid, expired or already used.</p>
        <p>You can sign up directly, sign in to an existing account or ask the sender for a new link.</p>
        <div className="rs-actions">
          <Button style="rs-primary" onClick={() => switchForm(true)}>Sign Up</Button>
          <Button onClick={() => switchForm(false)}>Sign in</Button>
        </div>
      </>}
    </section> : <>
      {invitation !== null && <p className="rs-account-intro">You've been invited to RoomSync Community.</p>}
      <form key={registering ? 'register' : 'login'} className="rs-panel rs-form" onSubmit={submit}>
        {registering && <label className="rs-field rs-wide">Display name
          <input name="name" autoComplete="name" maxLength={80} required />
        </label>}
        <label className="rs-field rs-wide">Username
          <input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={username} minLength={registering ? 3 : 1} maxLength={registering ? 32 : 64} required
            aria-describedby={registering ? 'username-hint' : undefined}
            onChange={event => setUsername(event.target.value)} />
        </label>
        {registering && <p className="rs-muted rs-wide" id="username-hint">Use 3–32 letters, numbers, underscores or hyphens. Start with a letter or number.</p>}
        <label className="rs-field rs-wide">Password
          <input name="password" type="password" autoComplete={registering ? 'new-password' : 'current-password'}
            minLength={registering ? 12 : undefined} maxLength={128} required
            aria-describedby={registering ? 'password-hint' : undefined} />
        </label>
        {registering && <p className="rs-muted rs-wide" id="password-hint">Use at least 12 characters.</p>}
        {error && <p className="rs-error rs-wide" role="alert">{error}</p>}
        <div className="rs-actions rs-wide">
          <Button type="submit" style="rs-primary" disabled={busy}>{registering ? 'Create account' : 'Sign in'}</Button>
          <Button disabled={busy} onClick={() => switchForm(!registering)}>{registering ? 'Back to sign in' : 'Sign Up'}</Button>
        </div>
        {!registering && demos.length > 0 && <label className="rs-field rs-wide rs-demo-option">Demo account
          <select value={demos.some(item => item.id === username) ? username : ''}
            onChange={event => setUsername(event.target.value)}>
            <option value="">Choose a demo account</option>
            {demos.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
      </form>
    </>}
  </main>
}

export function AuthBrand() {
  return <div className="rs-login-brand"><span className="rs-mark" aria-hidden="true">R</span>RoomSync Community</div>
}

export function SignedInInvitation({ member, onContinue, onLogout }: {
  member: Member
  onContinue: () => void
  onLogout: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function logout() {
    setBusy(true)
    setError('')
    try {
      await request('session', 'DELETE')
      onLogout()
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <main className="rs-main rs-login">
    <AuthBrand />
    <Heading title="Community account invitation" />
    <section className="rs-panel rs-auth-panel">
      <p>You are signed in as {member.name}. Sign out to create an account with this invitation.</p>
      {error && <p className="rs-error" role="alert">{error}</p>}
      <div className="rs-actions">
        <Button style="rs-primary" disabled={busy} onClick={() => void logout()}>Sign out to use invitation</Button>
        <Button disabled={busy} onClick={onContinue}>Continue to Community</Button>
      </div>
    </section>
  </main>
}

export function AccountInvite({ activityId }: { activityId?: string }) {
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  async function create() {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const invitation = await request<{ token: string }>('account-invitations', 'POST', { return_activity_id: activityId })
      setLink(new URL('/#/account-invite/' + invitation.token, window.location.origin).href)
      setNotice('Account invitation ready to share.')
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setNotice('Account invitation link copied.')
    } catch { setManual(true) }
  }

  return <section className="rs-account-invite" aria-label="Community account invitation">
    <div className="rs-actions">
      {!link ? <Button disabled={busy} onClick={() => void create()}>Invite to Community</Button> : <>
        <Button onClick={() => void copy()}>Copy account invitation link</Button>
        <Button onClick={() => setManual(!manual)}>{manual ? 'Hide link' : 'Show link'}</Button>
      </>}
    </div>
    {notice && <p className="rs-muted" role="status">{notice}</p>}
    {error && <p className="rs-error" role="alert">{error}</p>}
    {link && <p className="rs-muted">One person can use this link to open a Community account within 7 days.</p>}
    {manual && <label className="rs-field">Account invitation link
      <input readOnly value={link} onFocus={event => event.currentTarget.select()} />
    </label>}
  </section>
}
