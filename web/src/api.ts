export const kinds = ['运动', '桌游', '户外', '聚餐', '其他'] as const
export type Kind = typeof kinds[number]
export type Member = { id: string; name: string }
export type Draft = {
  title: string
  kind: Kind
  starts: string
  place: string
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
  active_count: number
  registration: 'joined' | 'withdrawn' | null
  last_cancelled_at: string | null
  roster?: { name: string }[]
}
export type Change = { field: 'starts' | 'place'; before: string; after: string }
export type Update = { id: number; activity_id: string; title: string; changes: Change[]; read_at: string | null }
export type Review = { changes: Change[]; count: number }
export type EditResult = { review: Review } | { activity: Activity; notified: number }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export async function request<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const result = await fetch('/api/' + path, {
    method,
    headers: data === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  if (!result.ok) {
    const { detail } = await result.json().catch(() => ({}))
    throw new ApiError(result.status, typeof detail === 'string' ? detail :
      result.status === 422 ? '请检查活动字段、时间和名额后重试。' : '本地服务暂不可用，请稍后重试。')
  }
  return result.json() as Promise<T>
}
