export const kinds = ['sports', 'board_games', 'outdoors', 'food', 'other'] as const
export type Kind = typeof kinds[number]
export const kindLabels: Record<Kind, string> = {
  sports: 'Sports', board_games: 'Board games', outdoors: 'Outdoors', food: 'Food', other: 'Other',
}
export type Member = { id: string; name: string }
export type FriendRelationship = { id: number; username: string; name: string; status: 'pending' | 'accepted' | 'declined'; incoming: boolean }
export type Visibility = 'public' | 'invite_only'
export const outcomeLabels = { held: 'Held', not_held: 'Did not take place' } as const
export type Outcome = keyof typeof outcomeLabels
export type RegionState = { id: string; name: string; counties: { id: string; name: string }[] }
export type CountyPreference = { county_id: string; state_id: string }
export type Draft = {
  title: string
  kind: Kind
  starts: string
  place: string
  map_url: string | null
  county_id: string | null
  capacity: number
  note: string
}
export type Activity = Draft & {
  id: string
  organizer: string
  organizer_id: string
  revision: number
  cancelled: boolean
  started: boolean
  meetup_today: boolean
  active_count: number
  registration: 'joined' | 'withdrawn' | null
  registration_id: number | null
  schedule_revision: number
  waitlist_id: number | null
  waitlist_state: 'queued' | 'confirm' | 'closed' | null
  last_cancelled_at: string | null
  state_id: string | null
  region_name: string | null
  visibility: Visibility
  invitation: 'invited' | 'declined' | null
  outcome: Outcome | null
  outcome_summary: string | null
  roster?: { name: string }[]
  has_venue_photo?: boolean
}
export type Change = { field: 'starts' | 'place'; before: string; after: string }
  | { field: 'map_url' | 'region'; before: string | null; after: string | null }
export type Update = {
  id: number; activity_id: string; title: string; changes: Change[]; read_at: string | null
} & (
  { kind: 'schedule'; question_id: null }
  | { kind: 'cancellation'; question_id: null }
  | { kind: 'publication'; question_id: null }
  | { kind: 'waitlist_promotion'; question_id: null }
  | { kind: 'reply'; question_id: number; reply_withdrawn: boolean }
)
export type InboxUpdate = Update | {
  kind: 'local_reply'; id: number; post_id: string; author: string | null; read_at: string | null
  reply_withdrawn: boolean; reply_hidden: boolean
} | {
  kind: 'skill_response'; id: string; title: string; read_at: string | null; status: 'accepted' | 'declined'
}
type TaskIdentity = { id: string; title: string; sender_id: string }
export type InboxSkillTask = TaskIdentity & {
  kind: 'skill_request'; proposal: string; listing: Pick<SkillListing, 'teach' | 'learn' | 'description'> | null
}
export type InboxTask = InboxSkillTask | (TaskIdentity & {
  kind: 'friend_request' | 'activity_invitation' | 'waitlist_confirmation'
})
export type Inbox = { todo: InboxTask[]; updates: InboxUpdate[]; counts: { todo: number; unread: number } }
export type DiscussionText = {
  body: string | null; created_at: string; author: string
  withdrawn: boolean; withdraw_until: string | null
}
export type Post = DiscussionText & { id: number; organizer: boolean }
export type LocalReply = DiscussionText & { id: number; hidden: boolean }
export type LocalPost = DiscussionText & CountyPreference & {
  id: string; region_name: string; is_author: boolean; activity_id: string | null; reply_count: number; hidden: boolean
  subscribed: boolean; post_kind: 'general' | 'question'; accepted_reply_id: number | null
}
export type LocalThread = LocalPost & { replies: LocalReply[] }
export type ExchangeStatus = 'pending' | 'accepted' | 'declined' | 'withdrawn'
export type SkillListing = CountyPreference & {
  id: string; description: string; teach: string; learn: string; owner: string
  region_name: string; is_owner: boolean; closed: boolean; created_at: string
}
export type SkillListingDetail = SkillListing & { request: { id: string; status: ExchangeStatus } | null }
export type Exchange = {
  id: string; listing_id: string | null; teach: string | null; learn: string | null
  status: ExchangeStatus; is_owner: boolean; requester: string; owner: string
  created_at: string; resolved_at: string | null
}
export type Question = Post & { replies: Post[] }
export type Coordination = { pinned_note: string | null; questions: Question[] }
export type Review = { changes: Change[]; count: number; waitlisted?: number }
export type EditResult = { review: Review } | { activity: Activity; notified: number }
export type LedgerReference = { configured: boolean; link: { group_id: number; url: string | null } | null }

export function isApprovedMapUrl(value: string) {
  if (!/^https:\/\//i.test(value) || /[\\\s\x00-\x1f\x7f]/u.test(value)) return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return false
    const host = url.hostname
    const mapPath = url.pathname === '/maps' || url.pathname.startsWith('/maps/')
    if (host === 'google.com' || host === 'www.google.com') return mapPath
    if (host === 'maps.google.com') return url.pathname === '/' || mapPath
    return ['maps.apple.com', 'openstreetmap.org', 'www.openstreetmap.org'].includes(host)
  } catch { return false }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const message = (error: unknown) => error instanceof ApiError
  ? error.message : 'Unable to connect to the local service. Try again.'

export async function request<T>(path: string, method = 'GET', data?: unknown, headers?: Record<string, string>): Promise<T> {
  const json = data !== undefined && !(data instanceof Blob)
  const result = await fetch('/api/' + path, {
    method,
    headers: json ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: json ? JSON.stringify(data) : data instanceof Blob ? data : undefined,
  })
  if (!result.ok) {
    const { detail } = await result.json().catch(() => ({}))
    throw new ApiError(result.status, typeof detail === 'string' ? detail :
      result.status === 422 ? 'Check the fields and try again.' : 'The local service is unavailable. Try again.')
  }
  return result.json() as Promise<T>
}
