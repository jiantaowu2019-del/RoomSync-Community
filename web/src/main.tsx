import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Bell, CalendarDays, Compass, Flag, MapPin, UsersRound } from 'lucide-react'
import { ApiError, kindLabels, kinds, message, request, type Activity, type Draft, type EditResult,
  type CountyPreference, type FriendRelationship, type LocalPost, type Member, type RegionState,
  type Inbox, type InboxTask, type InboxUpdate, type Review, type Update, type Visibility } from './api'
import { InboxView, inboxKey } from './inbox'
import { CoordinationPanels } from './coordination'
import { PrivateLedger, ShareActivity } from './attendance'
import { ActivityBilling } from './activityBilling'
import { RegionPicker, regionName } from './regions'
import { AudiencePicker, FriendsPage } from './friends'
import { LocalPostDetail, LocalPosts } from './localPosts'
import { ExchangeDetail, MyExchanges, SkillListings, SkillListingView } from './skillExchange'
import { LocalGuide, type VenueDetail } from './localGuide'
import { VenueSubmissionQueue } from './guideSubmissions'
import { MyReports, ReviewQueue } from './reports'
import { OutcomePanel } from './outcome'
import { WaitlistActions } from './waitlist'
import { MeetupCard } from './meetup'
import { AccountInvite, AuthEntry, SignedInInvitation, finishRegistration, readAccountInvitation } from './accounts'
import { ActivityForm, ActivityHeader, blankDraft, Button, Cards, Changes, Chip, Description, Facts, Filter,
  Heading, Hero, isClosed, spots, time, toLocalInput, type FormDraft } from './views'
import './prototype.css'
import './site.css'

const nav = [
  { key: 'discover', label: 'Discover', Icon: Compass },
  { key: 'guide', label: 'Local Guide', Icon: MapPin },
  { key: 'mine', label: 'My Activities', Icon: CalendarDays },
  { key: 'updates', label: 'Inbox', Icon: Bell },
  { key: 'friends', label: 'Friends', Icon: UsersRound },
  { key: 'reports', label: 'Reports', Icon: Flag },
] as const
type Section = typeof nav[number]['key'] | 'posts' | 'help' | 'skills' | 'exchanges'
const isActivityPage = (page: Section) => page === 'discover' || page === 'mine' || page === 'updates'
const discoverSections = { Activities: 'discover', 'Local Posts': 'posts', 'Neighborhood Help': 'help',
  'Skill Exchange': 'skills' } as const
const discoverChoices = ['Activities', 'Local Posts', 'Neighborhood Help', 'Skill Exchange'] as const
const tabs = ['Joined', 'Waitlisted', 'Organized', 'Invited'] as const
type MyTab = typeof tabs[number]
const activityViews = { Joined: 'joined', Waitlisted: 'waitlisted', Organized: 'hosted', Invited: 'invited' }
const categories = ['All', ...kinds] as const
const readRoute = () => {
  const [path, query] = window.location.hash.replace(/^#\/?/, '').split('?', 2)
  const [section, id, target] = path.split('/')
  const page: Section = section === 'inbox' ? 'updates' : section === 'mine' || section === 'updates'
    || section === 'friends' || section === 'posts' || section === 'help' || section === 'skills' || section === 'exchanges'
    || section === 'reports' || section === 'guide'
    ? section : 'discover'
  const question = Number(/^question-([1-9]\d*)$/.exec(target ?? '')?.[1])
  const params = new URLSearchParams(query)
  const selected = params.get('tab')
  const tab = page === 'mine' ? tabs.find(value => value.toLowerCase() === selected) ?? 'Joined' : undefined
  const validId = page === 'guide' ? /^[a-z0-9]+(?:-[a-z0-9]+)*$/ : /^[a-z0-9]+$/
  return { page, id: validId.test(id ?? '') ? id : '',
    question: Number.isSafeInteger(question) ? question : undefined, tab,
    guideFromSaved: page === 'guide' && params.get('from') === 'saved',
    reply: (page === 'posts' || page === 'help') && /^reply-[1-9]\d*$/.test(target ?? '') ? target : undefined,
    fromInbox: params.get('from') === 'inbox',
    meetup: params.get('focus') === 'meet-up',
    friendTarget: /^friend-request-[1-9]\d*$/.test(params.get('focus') ?? '') ? params.get('focus')! : undefined }
}

function Brand({ mobile = false }: { mobile?: boolean }) {
  return <div className={mobile ? 'rs-mobile-brand' : 'rs-brand'}>
    <span className="rs-mark" aria-hidden="true">R</span><span>RoomSync<small>Community</small></span>
  </div>
}

function App() {
  const [member, setMember] = useState<Member | null>()
  const [invitation, setInvitation] = useState(readAccountInvitation)
  const [error, setError] = useState('')
  const load = () => {
    setError('')
    request<Member>('session').then(setMember, error => {
      if (error instanceof ApiError && error.status === 401) setMember(null)
      else setError(message(error))
    })
  }
  useEffect(load, [])
  useEffect(() => {
    const read = () => setInvitation(readAccountInvitation())
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])

  function clearInvitation(activityId: string | null = null) {
    finishRegistration(activityId)
    setInvitation(null)
  }

  if (member === undefined) return <main className="rs-main">
    {error ? <><p role="alert">{error}</p><Button onClick={load}>Try again</Button></> : <p role="status">Connecting to the local community…</p>}
  </main>
  if (!member) return <AuthEntry invitation={invitation} onLogin={setMember} onLeaveInvitation={clearInvitation}
    onRegister={result => { clearInvitation(result.return_activity_id); setMember(result.member) }} />
  if (invitation !== null) return <SignedInInvitation member={member}
    onContinue={clearInvitation} onLogout={() => setMember(null)} />
  return <Community member={member} onLogout={() => setMember(null)} />
}

function Community({ member, onLogout }: { member: Member; onLogout: () => void }) {
  const [route, setRoute] = useState(readRoute)
  const [category, setCategory] = useState<typeof categories[number]>('All')
  const [regions, setRegions] = useState<RegionState[]>([])
  const [regionError, setRegionError] = useState('')
  const [stateId, setStateId] = useState('')
  const [countyId, setCountyId] = useState('')
  const [homeCounty, setHomeCounty] = useState<CountyPreference | null>(null)
  const scopeSelected = useRef(false)
  const [tab, setTab] = useState<MyTab>(route.tab ?? 'Joined')
  const [friends, setFriends] = useState<FriendRelationship[]>()
  const [friendError, setFriendError] = useState('')
  const [visibility, setVisibility] = useState<Visibility | null>('public')
  const [invitees, setInvitees] = useState<string[]>([])
  const [mode, setMode] = useState<'browse' | 'form' | 'preview' | 'review'>('browse')
  const [activity, setActivity] = useState<Activity | null>(null)
  const [list, setList] = useState<{ key: string; items: Activity[] }>()
  const [inbox, setInbox] = useState<Inbox>()
  const [inboxError, setInboxError] = useState('')
  const [openUpdate, setOpenUpdate] = useState<number>()
  const [form, setForm] = useState<FormDraft>(blankDraft)
  const [editTarget, setEditTarget] = useState<Activity | null>(null)
  const [sourcePost, setSourcePost] = useState<LocalPost>()
  const [duplicateSource, setDuplicateSource] = useState<Activity>()
  const [draft, setDraft] = useState<Draft>()
  const [key, setKey] = useState('')
  const [review, setReview] = useState<Review>()
  const [confirmation, setConfirmation] = useState<'event' | 'registration'>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const main = useRef<HTMLElement>(null)
  const pollingVersion = useRef(0)
  const pendingAction = useRef(false)
  const lastInboxItem = useRef<string | null>(null)

  function move(page: Section, id = '', question?: number, myTab = tab, target: {
    reply?: string; fromInbox?: boolean; friendTarget?: string; meetup?: boolean; guideFromSaved?: boolean
  } = {}) {
    const targetTab = page === 'mine' ? myTab : undefined
    const { reply, fromInbox = false, friendTarget, meetup = false, guideFromSaved = false } = target
    setRoute({ page, id, question, tab: targetTab, reply, fromInbox, friendTarget, meetup, guideFromSaved })
    if (!id) setActivity(null)
    if (targetTab) setTab(targetTab)
    const query = new URLSearchParams()
    if (targetTab && targetTab !== 'Joined') query.set('tab', targetTab.toLowerCase())
    if (fromInbox) query.set('from', 'inbox')
    if (guideFromSaved) query.set('from', 'saved')
    if (friendTarget) query.set('focus', friendTarget)
    if (meetup) query.set('focus', 'meet-up')
    const hash = '#/' + (page === 'updates' ? 'inbox' : page) + (id ? '/' + id : '')
      + (question ? '/question-' + question : reply ? '/' + reply : '') + (query.size ? '?' + query : '')
    if (location.hash !== hash) history.pushState(null, '', hash)
    setMode('browse')
    setConfirmation(undefined)
    setNotice('')
    setError('')
    setRefresh(value => value + 1)
    if (!question && !reply && !friendTarget && !meetup && !(page === 'updates' && !id && lastInboxItem.current)) focusPage()
  }

  function focusPage() {
    requestAnimationFrame(() => {
      main.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    })
  }

  useEffect(() => {
    const back = () => {
      const location = readRoute()
      setRoute(location)
      if (!location.id) setActivity(null)
      if (location.tab) setTab(location.tab)
      setMode('browse')
      setError('')
      setNotice('')
      setConfirmation(undefined)
      if (!location.question && !location.reply && !location.friendTarget && !location.meetup
        && !(location.page === 'updates' && !location.id && lastInboxItem.current)) focusPage()
    }
    window.addEventListener('hashchange', back)
    return () => window.removeEventListener('hashchange', back)
  }, [])

  useEffect(() => {
    request<RegionState[]>('regions').then(setRegions, error => setRegionError(message(error)))
    request<CountyPreference | null>('discover/county').then(preferred => {
      setHomeCounty(preferred)
      if (preferred && !scopeSelected.current) {
        setStateId(preferred.state_id)
        setCountyId(preferred.county_id)
      }
    }, error => setRegionError(message(error)))
  }, [])

  useEffect(() => {
    if (route.page !== 'friends' && !(mode === 'form' && !editTarget && !sourcePost)) return
    let live = true
    setFriendError('')
    request<FriendRelationship[]>('friends').then(items => { if (live) setFriends(items) },
      error => { if (live) setFriendError(message(error)) })
    return () => { live = false }
  }, [route.page, mode, editTarget, sourcePost])

  const listKey = route.page === 'mine'
    ? 'activities?view=' + activityViews[tab]
    : 'activities?view=discover' + (category === 'All' ? '' : '&kind=' + encodeURIComponent(category))
      + (stateId ? '&state_id=' + encodeURIComponent(stateId) : '')
      + (countyId ? '&county_id=' + encodeURIComponent(countyId) : '')
  useEffect(() => {
    if (mode !== 'browse' || !isActivityPage(route.page) || (!route.id && route.page === 'updates')) return
    let live = true
    const path = route.id ? 'activities/' + route.id : listKey
    request<Activity | Activity[]>(path).then(data => {
      if (!live) return
      if (Array.isArray(data)) setList({ key: listKey, items: data })
      else setActivity(data)
    }, err => { if (live) setError(message(err)) })
    return () => { live = false }
  }, [route.page, route.id, listKey, mode, refresh])

  useEffect(() => {
    let live = true
    const load = async () => {
      const version = ++pollingVersion.current
      try {
        const next = await request<Inbox>('inbox')
        if (live && version === pollingVersion.current) {
          setInbox(next)
          setInboxError('')
        }
      } catch (err) {
        if (live && version === pollingVersion.current) setInboxError(message(err))
      }
    }
    void load()
    const interval = window.setInterval(load, 8000)
    window.addEventListener('focus', load)
    return () => {
      live = false
      window.clearInterval(interval)
      window.removeEventListener('focus', load)
    }
  }, [route.page, refresh])

  async function action(run: () => Promise<void>) {
    if (pendingAction.current) return
    pendingAction.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await run() }
    catch (error) { setError(message(error)) }
    finally {
      pendingAction.current = false
      setBusy(false)
    }
  }

  function chooseScope(state: string, county = '') {
    scopeSelected.current = true
    setStateId(state)
    setCountyId(county)
  }

  function saveHomeCounty() {
    return action(async () => {
      setHomeCounty(await request<CountyPreference>('discover/county', 'PUT', { county_id: countyId }))
      setNotice('Your default county was saved.')
    })
  }

  function startForm({ edit = null, post, duplicate, venue }: {
    edit?: Activity | null; post?: LocalPost; duplicate?: Activity; venue?: VenueDetail
  } = {}) {
    const target = edit ?? duplicate
    setEditTarget(edit)
    setSourcePost(post)
    setDuplicateSource(duplicate)
    setForm(target ? { title: target.title, kind: target.kind, starts: edit ? toLocalInput(edit.starts) : '',
      place: target.place, map_url: target.map_url, county_id: target.county_id,
      capacity: String(target.capacity), note: target.note } : {
      ...blankDraft,
      county_id: venue?.county_id ?? post?.county_id ?? null,
      place: (venue?.address && venue.address.length <= 100 ? venue.address : venue?.name.slice(0, 100)) ?? '',
      map_url: venue?.map_url ?? null,
    })
    setKey(crypto.randomUUID())
    setVisibility(duplicate ? null : 'public')
    setInvitees([])
    setError('')
    setNotice('')
    setConfirmation(undefined)
    setMode('form')
    focusPage()
  }

  function submit(draft: Draft) {
    setDraft(draft)
    if (editTarget) void applyEdit(editTarget, draft, false)
    else {
      if (visibility === 'invite_only' && !invitees.length) {
        setError('Choose at least one accepted friend to invite.')
        focusPage()
        return
      }
      setError('')
      setMode('preview')
      focusPage()
    }
  }

  function applyEdit(target: Activity, data: Draft, confirm: boolean) {
    return action(async () => {
      const result = await request<EditResult>('activities/' + target.id, 'PATCH',
        { ...data, revision: target.revision, confirm })
      if ('review' in result) {
        setReview(result.review)
        setMode('review')
      } else {
        setActivity(result.activity)
        setMode('browse')
        setNotice(result.notified ? `Activity updated. Notified ${result.notified} registered members.` : 'Activity updated.')
      }
      focusPage()
    })
  }

  function publish(data: Draft) {
    if (!visibility) return
    return action(async () => {
      const result = await request<Activity>('activities', 'POST', {
        ...data, key, visibility, invitees: visibility === 'invite_only' ? invitees : [],
        source_post_id: sourcePost?.id,
      })
      setActivity(result)
      if (sourcePost) move('posts', sourcePost.id)
      else move('mine', result.id, undefined, 'Organized')
      setNotice('Activity published.')
    })
  }

  function registration(item: Activity, method: 'PUT' | 'DELETE', waitlistKey?: string) {
    return action(async () => {
      try {
        const target = 'activities/' + item.id + '/registration'
          + (method === 'DELETE' && item.registration_id ? '?registration_id=' + item.registration_id : '')
        const updated = await request<Activity>(target, method, waitlistKey ? {
          request_key: waitlistKey, auto_enroll: true, schedule_revision: item.schedule_revision,
        } : undefined)
        setActivity(updated)
        setRefresh(value => value + 1)
        setNotice(method === 'DELETE' ? 'Registration cancelled. Your spot is available again.'
          : updated.waitlist_id ? 'You joined the waitlist.' : 'Registration confirmed.')
        setConfirmation(undefined)
        focusPage()
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setActivity(await request<Activity>('activities/' + item.id))
          setConfirmation(undefined)
        }
        throw err
      }
    })
  }

  function changeWaitlist(item: Activity, confirm: boolean) {
    return action(async () => {
      const activityPath = 'activities/' + item.id
      const path = activityPath + '/waitlist/' + item.waitlist_id
      try {
        const updated = confirm
          ? await request<Activity>(path + '/confirmation', 'PUT', { schedule_revision: item.schedule_revision })
          : await request<Activity>(path, 'DELETE')
        setActivity(updated)
        setRefresh(value => value + 1)
        setNotice(updated.registration === 'joined' ? 'You are registered for this activity.'
          : updated.waitlist_id ? 'Waitlist status updated.' : 'You left the waitlist.')
        focusPage()
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) setActivity(await request<Activity>(activityPath))
        throw err
      }
    })
  }

  function cancel(item: Activity) {
    return action(async () => {
      setActivity(await request<Activity>('activities/' + item.id + '/cancel', 'POST'))
      setConfirmation(undefined)
      setNotice('Activity cancelled.')
      focusPage()
    })
  }

  function removeCancelledVenuePhoto(item: Activity) {
    return action(async () => {
      await request('activities/' + item.id + '/meet-up/photo', 'DELETE')
      setActivity(current => current?.id === item.id ? { ...current, has_venue_photo: false } : current)
      setNotice('Venue photo removed.')
    })
  }

  function declineInvitation(item: Activity) {
    return action(async () => {
      setActivity(await request<Activity>('activities/' + item.id + '/invitation/decline', 'POST'))
      setRefresh(value => value + 1)
      setNotice('Invitation declined.')
      focusPage()
    })
  }

  function showUpdate(update: InboxUpdate, fromDetail = false) {
    if (update.kind === 'schedule' && openUpdate === update.id && !fromDetail) {
      setOpenUpdate(undefined)
      return
    }
    return action(async () => {
      lastInboxItem.current = inboxKey(update)
      if (!update.read_at) {
        const endpoint = update.kind === 'local_reply' ? 'inbox/local-replies/'
          : update.kind === 'skill_response' ? 'inbox/skill-exchanges/' : 'updates/'
        const { read_at } = await request<{ read_at: string }>(endpoint + update.id + '/read', 'PUT')
        ++pollingVersion.current
        setInbox(current => {
          if (!current) return current
          const updates = current.updates.map(item => inboxKey(item) === inboxKey(update) ? { ...item, read_at } : item)
          return { ...current, updates, counts: { ...current.counts, unread: updates.filter(item => !item.read_at).length } }
        })
      }
      if (update.kind === 'reply') move('updates', update.activity_id, update.question_id)
      else if (update.kind === 'cancellation' || update.kind === 'publication' || update.kind === 'waitlist_promotion') {
        setActivity(null)
        move('updates', update.activity_id)
      }
      else if (update.kind === 'local_reply') move('posts', update.post_id, undefined, tab,
        { reply: 'reply-' + update.id, fromInbox: true })
      else if (update.kind === 'skill_response') move('exchanges', update.id, undefined, tab, { fromInbox: true })
      else {
        if (fromDetail) move('updates')
        setOpenUpdate(update.id)
      }
    })
  }

  function showInboxTask(item: InboxTask) {
    lastInboxItem.current = inboxKey(item)
    if (item.kind === 'friend_request') move('friends', '', undefined, tab, { fromInbox: true, friendTarget: 'friend-request-' + item.id })
    else if (item.kind === 'skill_request') move('exchanges', item.id, undefined, tab, { fromInbox: true })
    else move('updates', item.id)
  }

  function clearSkillTask(id: string) {
    ++pollingVersion.current
    setInbox(current => {
      if (!current) return current
      const todo = current.todo.filter(item => item.kind !== 'skill_request' || item.id !== id)
      return { ...current, todo, counts: { ...current.counts, todo: todo.length } }
    })
    setRefresh(value => value + 1)
  }

  const isActivityRoute = isActivityPage(route.page)
  const discoverSection = discoverChoices.find(choice => discoverSections[choice] === route.page)
  const active = isActivityRoute && activity?.id === route.id ? activity : null
  const updates = inbox?.updates ?? []
  const unreadSchedules = new Map<string, Update>()
  for (const update of updates) {
    if (update.kind === 'schedule' && !update.read_at && !unreadSchedules.has(update.activity_id)) {
      unreadSchedules.set(update.activity_id, update)
    }
  }
  const changed = new Set(unreadSchedules.keys())
  const items = list?.key === listKey ? list.items : undefined
  const isUpcoming = (item: Activity) => !isClosed(item)
    && (item.registration !== 'withdrawn' || !!item.waitlist_id) && item.invitation !== 'declined'
  const upcoming = items?.filter(isUpcoming)
  const historyItems = items?.filter(item => !isUpcoming(item)).reverse()
  const spotlight = route.page === 'discover' && category === 'All' && !stateId && items?.[0]?.id === 'badminton' ? items[0] : undefined
  const backLabel = nav.find(entry => entry.key === route.page)?.label ?? 'Discover'
  const latest = active && updates.find(update => update.kind === 'schedule' && update.activity_id === active.id)
  const host = active?.organizer_id === member.id
  const joined = active?.registration === 'joined'

  function scheduleAction(item: Activity) {
    const update = unreadSchedules.get(item.id)
    return update && <Button disabled={busy} onClick={() => void showUpdate(update, true)}>View schedule changes</Button>
  }

  function meetupAction(item: Activity) {
    if (item.cancelled || (item.organizer_id !== member.id && item.registration !== 'joined')) return null
    return <Button onClick={() => move('mine', item.id, undefined, tab, { meetup: true })}>Meet-up Card</Button>
  }

  function showMine() {
    move('mine', '', undefined, 'Joined')
  }

  function revise() {
    setError('')
    setMode('form')
    focusPage()
  }

  return <div className="rs-shell">
    <header className="rs-top">
      <Brand mobile /><span className="rs-environment">Local Community</span>
      <div className="rs-demo-role"><span>{member.name}</span><Button disabled={busy} onClick={() =>
        void action(async () => { await request('session', 'DELETE'); onLogout() })}>Sign out</Button></div>
      <Button style="rs-primary" disabled={busy} onClick={() => startForm()}>＋ Publish activity</Button>
    </header>
    <aside className="rs-sidebar">
      <Brand />
      <nav className="rs-nav" aria-label="Activity navigation">
        {nav.map(({ key, label, Icon }) => <button type="button" key={key} disabled={busy}
          aria-current={(route.page === key || (key === 'discover' && (discoverSection || route.page === 'exchanges'))) && mode === 'browse' ? 'page' : undefined}
          onClick={() => move(key)}><Icon aria-hidden="true" />{label}
          {key === 'updates' && inbox && <span className="rs-inbox-nav-counts">
            {inbox.counts.todo > 0 && <span data-inbox="todo" className="rs-inbox-count" aria-label={`${inbox.counts.todo} pending`}>{inbox.counts.todo}</span>}
            {inbox.counts.unread > 0 && <span data-inbox="updates" className="rs-inbox-count" aria-label={`${inbox.counts.unread} unread`}>{inbox.counts.unread}</span>}
          </span>}
        </button>)}
      </nav>
      <div className="rs-identity"><span className="rs-avatar" aria-hidden="true">{member.name[0]}</span>
        <span><strong>{member.name}</strong><small>Signed in</small></span>
      </div>
    </aside>
    <div className="rs-workspace">
      <main className="rs-main" tabIndex={-1} ref={main}>
        {notice && <p className="rs-notice" role="status">{notice}</p>}
        {error && <div className="rs-error rs-feedback" role="alert">{error}
          {route.id && <Button disabled={busy} onClick={() => move(route.page, route.id)}>Reload activity</Button>}
          {route.id && route.page === 'updates' && !active && <Button onClick={() => move('updates')}>← Back to Inbox</Button>}
          {!route.id && mode === 'browse' && <Button disabled={busy} onClick={() => move(route.page)}>Try again</Button>}
        </div>}

        {mode === 'form' && <>
          {regionError && <p className="rs-error" role="alert">{regionError}</p>}
          <ActivityForm form={form} setForm={setForm} activity={editTarget} busy={busy}
            regions={regions} submit={submit} back={() => move(route.page, route.id)}
            lockedRegion={sourcePost?.region_name} duplicateSource={duplicateSource}
            audience={!editTarget && !sourcePost && <AudiencePicker visibility={visibility} onVisibility={setVisibility}
              invitees={invitees} onInvitees={setInvitees} relationships={friends} error={friendError} />} />
        </>}
        {mode === 'preview' && draft && visibility && <>
          <Heading title="Publication preview">Review the time, location and spots members will see.</Heading>
          <ActivityHeader item={draft} organizer={member.name} visibility={visibility} preview />
          {sourcePost && <p className="rs-invitation-preview">Public activity linked to your local post</p>}
          {duplicateSource && visibility === 'public' && <p className="rs-invitation-preview">Audience · Public</p>}
          {visibility === 'invite_only' && <p className="rs-invitation-preview">Invitees · {invitees.map(id => friends?.find(friend => friend.username === id)?.name ?? id).join(', ')}</p>}
          <div className="rs-detail-grid">
            <Facts item={draft} availability={`${draft.capacity} participant spots`} region={regionName(regions, draft.county_id)} />
            <section className="rs-panel rs-join" aria-label="Publication actions">
              <Button style="rs-primary" disabled={busy} onClick={() => void publish(draft)}>Publish</Button>
              <Button disabled={busy} onClick={revise}>Back to editing</Button>
            </section>
          </div>
          <Description note={draft.note} />
        </>}
        {mode === 'review' && draft && review && editTarget && <>
          <Heading title="Confirm activity changes">{editTarget.title}</Heading>
          <section className="rs-panel rs-change-preview" aria-label="Previous and new schedule">
            <Changes changes={review.changes} />
            {review.count > 0 && <p>{review.count} registered members will be notified. Their registrations remain active.</p>}
            {!!review.waitlisted && <p>{review.waitlisted} waitlisted members will need to confirm the new schedule. Their queue positions are kept.</p>}
            <div className="rs-actions">
              <Button style="rs-primary" disabled={busy} onClick={() => void applyEdit(editTarget, draft, true)}>
                {review.waitlisted ? 'Save changes and notify' : 'Save and notify ' + review.count}
              </Button>
              <Button disabled={busy} onClick={revise}>Back to editing</Button>
            </div>
          </section>
        </>}
        {mode === 'browse' && isActivityRoute && route.id && !active && !error && <p role="status">Loading activity…</p>}
        {mode === 'browse' && active && <>
          <Button style="rs-back" onClick={() => move(route.page)}>← Back to {backLabel}</Button>
          <ActivityHeader item={active} organizer={active.organizer} visibility={active.visibility} />
          <div className="rs-detail-grid">
            <Facts item={active} region={active.region_name} showDirections
              availability={`${active.active_count} registered${isClosed(active) ? '' : ` · ${spots(active)} spots left`}`} />
            <section className="rs-panel rs-join" aria-label="Activity actions">
              <div><Chip item={active} member={member} /></div>
              {active.cancelled ? <p>{host ? 'You cancelled this activity.' : 'The organizer cancelled this activity.'}</p>
                : isClosed(active) ? (!active.outcome && <p>The activity has started. Registration is closed.</p>)
                : host ? <>
                  <Button disabled={busy} onClick={() => startForm({ edit: active })}>Edit activity</Button>
                  <Button style="rs-danger" disabled={busy} onClick={() => setConfirmation('event')}>Cancel activity</Button>
                </> : joined ? <>
                  <Button disabled={busy} onClick={() => setConfirmation('registration')}>Cancel registration</Button>
                  <Button onClick={showMine}>View my activities</Button>
                </> : active.invitation === 'declined' ? <p>You declined this invitation.</p>
                  : active.waitlist_id ? null
                    : spots(active) ? <Button style="rs-primary" disabled={busy} onClick={() => void registration(active, 'PUT')}>Join</Button>
                      : active.visibility === 'invite_only' && <Button disabled>Full</Button>}
              {active.visibility === 'public' && !host && !joined &&
                (active.waitlist_id || (!isClosed(active) && !spots(active))) &&
                <WaitlistActions key={active.id + ':' + active.schedule_revision + ':' + active.waitlist_id}
                  activity={active} busy={busy} join={key => void registration(active, 'PUT', key)}
                  confirm={() => void changeWaitlist(active, true)} leave={() => void changeWaitlist(active, false)} />}
              {active.invitation === 'invited' && !joined && !isClosed(active) &&
                <Button disabled={busy} onClick={() => void declineInvitation(active)}>Decline invitation</Button>}
              {host && !active.outcome && <Button disabled={busy} onClick={() => startForm({ duplicate: active })}>Duplicate Activity</Button>}
              {latest && <Button disabled={busy} onClick={() => void showUpdate(latest, true)}>View schedule changes</Button>}
              {joined && !active.cancelled && <>
                <a className="rs-button" href={`/api/activities/${active.id}/calendar.ics`} download>Add to calendar</a>
                <p className="rs-muted">Download the current arrangement as a calendar file.</p>
              </>}
              <ShareActivity key={active.id} activityId={active.id} />
              {active.last_cancelled_at && <p className="rs-muted">Last cancelled registration · {time(active.last_cancelled_at)}</p>}
            </section>
          </div>
          {confirmation && <section className="rs-panel rs-dialog" aria-label="Confirm cancellation">
            <h2>{confirmation === 'event' ? 'Cancel this activity?' : 'Cancel your registration?'}</h2>
            <p>{confirmation === 'event' ? 'Registered participants will get an Inbox update. They can still find the activity in My Activities.' : 'Your spot will become available to other members.'}</p>
            <div className="rs-actions">
              <Button style="rs-danger" disabled={busy} onClick={() => void (confirmation === 'event'
                ? cancel(active) : registration(active, 'DELETE'))}>Confirm cancellation</Button>
              <Button disabled={busy} onClick={() => setConfirmation(undefined)}>Back</Button>
            </div>
          </section>}
          {!active.cancelled && (host || joined) && <MeetupCard key={'meet-up-' + active.id}
            activity={active} host={host} focus={route.meetup} />}
          {host && active.cancelled && active.has_venue_photo && <section className="rs-panel rs-description">
            <h2>Venue photo</h2>
            <Button disabled={busy} onClick={() => void removeCancelledVenuePhoto(active)}>Remove venue photo</Button>
          </section>}
          <Description note={active.note} />
          {!active.cancelled && isClosed(active) && <OutcomePanel key={'outcome-' + active.id} activity={active}
            canEdit={!!host} disabled={busy} onSaved={updated => setActivity(current => current?.id === updated.id ? updated : current)}
            planNext={() => startForm({ duplicate: active })} />}
          {active.visibility === 'public' && <AccountInvite key={`account-invite-${active.id}`} activityId={active.id} />}
          <CoordinationPanels key={active.id} activity={active} host={host} questionId={route.question} />
          {host && <section className="rs-panel rs-description">
            <h2>Roster · {active.active_count} registered</h2>
            {active.roster?.length ? <ul className="rs-members">{active.roster.map((row, index) =>
              <li key={index}>{row.name}</li>)}</ul> : <p>No one has registered yet.</p>}
          </section>}
          <ActivityBilling key={`billing-${active.id}`} activityId={active.id} />
          {host && <PrivateLedger key={`ledger-${active.id}`} activityId={active.id} />}
        </>}
        {mode === 'browse' && !route.id && discoverSection && <>
          <Heading title="Discover" />
          <Filter group="Discover sections" choices={discoverChoices} value={discoverSection}
            onSelect={section => move(discoverSections[section])} />
          <div className="rs-region-filter" role="group" aria-label="Activity region">
            <RegionPicker filter states={regions} stateId={stateId} countyId={countyId}
              onState={id => chooseScope(id)} onCounty={id => chooseScope(stateId, id)} />
          </div>
          <div className="rs-actions rs-region-actions">
            {countyId && <Button onClick={() => chooseScope(stateId)}>Expand Area</Button>}
            {countyId && countyId !== homeCounty?.county_id &&
              <Button disabled={busy} onClick={() => void saveHomeCounty()}>Use as my county</Button>}
            {homeCounty && homeCounty.county_id !== countyId &&
              <Button onClick={() => chooseScope(homeCounty.state_id, homeCounty.county_id)}>Go to my county</Button>}
          </div>
          {regionError && <p className="rs-error" role="alert">{regionError}</p>}
          {route.page === 'skills' ? <SkillListings states={regions} state={stateId} county={countyId} mine={false}
            open={id => move('skills', id)} />
            : route.page !== 'discover' ? <LocalPosts key={route.page} states={regions} state={stateId} county={countyId}
            questions={route.page === 'help'} open={id => move(route.page, id)} /> : <>
            {spotlight && <Hero item={spotlight} member={member} open={() => move('discover', spotlight.id)} />}
            <div className="rs-section-title"><h2>Upcoming activities</h2><small>Sorted by start time</small></div>
            <Filter group="Category" choices={categories} value={category} onSelect={setCategory}
              label={choice => choice === 'All' ? choice : kindLabels[choice]} />
            {items ? <Cards items={spotlight ? items.slice(1) : items} member={member} changed={changed}
              open={id => move('discover', id)} empty={spotlight ? 'No other upcoming activities.' : 'No upcoming activities in this category.'} />
              : !error && <p role="status">Loading activity…</p>}
          </>}
        </>}
        {mode === 'browse' && (route.page === 'posts' || route.page === 'help') && route.id && <LocalPostDetail key={route.id}
          id={route.id} replyTarget={route.reply} fromInbox={route.fromInbox} help={route.page === 'help'}
          back={question => move(route.fromInbox ? 'updates' : question ? 'help' : 'posts')} createActivity={post => startForm({ post })}
          viewActivity={id => move('discover', id)} />}
        {mode === 'browse' && route.page === 'skills' && route.id === 'mine' && <SkillListings
          states={regions} state={stateId} county={countyId} mine open={id => move('skills', id)} />}
        {mode === 'browse' && route.page === 'skills' && route.id && route.id !== 'mine' && <SkillListingView
          key={route.id} id={route.id} viewRequest={id => move('exchanges', id)} />}
        {mode === 'browse' && route.page === 'exchanges' && (route.id ? <ExchangeDetail
          key={route.id} id={route.id} fromInbox={route.fromInbox} onChange={() => setRefresh(value => value + 1)} />
          : <MyExchanges />)}
        {mode === 'browse' && route.page === 'guide' && <LocalGuide id={route.id} fromSaved={route.guideFromSaved}
          member={member} regions={regions} regionError={regionError}
          planActivity={venue => startForm({ venue })}
          open={(id, guideFromSaved) => move('guide', id, undefined, tab, { guideFromSaved })} />}
        {mode === 'browse' && !route.id && route.page === 'mine' && <>
          <Heading title="My Activities" />
          <Filter group="My Activities tabs" choices={tabs} value={tab}
            onSelect={selection => move('mine', '', undefined, selection)} />
          {upcoming && historyItems ? <>
            <section aria-labelledby="upcoming-title">
              <div className="rs-section-title"><h2 id="upcoming-title">Upcoming</h2></div>
              <Cards items={upcoming} member={member} changed={changed} open={id => move('mine', id)}
                nextStep={item => item.invitation === 'invited' && item.registration !== 'joined' ? 'Review invitation' : 'View activity'}
                actions={item => <>{meetupAction(item)}{scheduleAction(item)}</>}
                empty={tab === 'Invited' ? 'No upcoming invitations.' : tab === 'Waitlisted' ? 'No upcoming waitlisted activities.' : 'No upcoming activities.'} />
            </section>
            <section aria-labelledby="history-title">
              <div className="rs-section-title"><h2 id="history-title">History</h2></div>
              <Cards items={historyItems} member={member} changed={changed} open={id => move('mine', id)}
                actions={item => <>
                  {item.meetup_today && meetupAction(item)}
                  {scheduleAction(item)}
                  {item.organizer_id === member.id &&
                    <Button disabled={busy} onClick={() => startForm({ duplicate: item })}>Duplicate Activity</Button>}
                </>}
                empty={tab === 'Invited' ? 'No past or declined invitations.' : tab === 'Waitlisted' ? 'No closed waitlists.' : 'No past or cancelled activities.'} />
            </section>
          </> : !error && <p role="status">Loading activity…</p>}
        </>}
        {mode === 'browse' && route.page === 'friends' && <>
          {route.fromInbox && <Button style="rs-back" onClick={() => move('updates')}>← Back to Inbox</Button>}
          <FriendsPage relationships={friends} focusRequest={route.friendTarget}
            onChange={items => { setFriends(items); setRefresh(value => value + 1) }} error={friendError} />
        </>}
        {mode === 'browse' && route.page === 'reports' &&
          (route.id === 'queue' ? <ReviewQueue /> : route.id === 'venues' ? <VenueSubmissionQueue /> : <MyReports />)}
        {mode === 'browse' && !route.id && route.page === 'updates' && <>
          {inboxError && <div className="rs-error rs-feedback" role="alert">{inboxError}
            <Button onClick={() => setRefresh(value => value + 1)}>Retry Inbox</Button></div>}
          <InboxView data={inbox} busy={busy} failed={!!inboxError} returnKey={lastInboxItem.current}
            openUpdate={openUpdate} onTask={showInboxTask} onUpdate={item => void showUpdate(item)}
            onActivity={id => move('updates', id)} onSkillTaskResolved={clearSkillTask} />
        </>}
      </main>
    </div>
  </div>
}

createRoot(document.getElementById('rs-activity-concept')!).render(<App />)
