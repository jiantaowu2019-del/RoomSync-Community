import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

test.use({ trace: 'off' })

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/activity-follow-through'
const title = 'Queens badminton follow-up'
const summary = 'Four players met at Court 2 and planned another doubles session.'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function signUp(context: BrowserContext, name: string, suffix: string) {
  const username = 'follow-' + name.toLowerCase() + '-' + suffix
  const response = await context.request.post('/api/accounts', {
    data: { username, name, password: randomBytes(20).toString('base64url') },
  })
  expect(response.status()).toBe(201)
  return username
}

async function capture(page: Page, name: string) {
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 860 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: evidence + '/follow-' + name + '-' + width + '.png', fullPage: true })
  }
}

test('a member follows a post to signup and the organizer records the outcome and plans a new activity', async ({ browser, baseURL }) => {
  test.setTimeout(110_000)
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ baseURL })))
  const [hostContext, followerContext, otherContext] = contexts
  try {
    const suffix = randomBytes(3).toString('hex')
    const [, followerUsername] = await Promise.all([
      signUp(hostContext, 'Casey', suffix), signUp(followerContext, 'Zhou', suffix), signUp(otherContext, 'Lin', suffix),
    ])
    const friendResponse = await hostContext.request.post('/api/friends/requests', { data: { username: followerUsername } })
    expect(friendResponse.status()).toBe(201)
    const [friend] = await friendResponse.json() as { id: number }[]
    expect((await followerContext.request.patch('/api/friends/requests/' + friend.id, { data: { status: 'accepted' } })).status()).toBe(200)

    const post = await hostContext.request.post('/api/local-posts', {
      data: { body: 'Interested in a short doubles practice after work?', county_id: 'us-ny-queens' },
    })
    expect(post.status()).toBe(201)
    const { id: postId } = await post.json() as { id: string }
    const postPath = '/#/posts/' + postId
    const [host, follower, other] = await Promise.all(contexts.map(context => context.newPage()))
    await Promise.all([host.goto(postPath), follower.goto(postPath), other.goto(postPath)])
    await button(follower, 'Notify me when an activity is published').click()
    await expect(button(follower, 'Stop notifications')).toBeVisible()
    await follower.reload()
    await expect(button(follower, 'Stop notifications')).toBeVisible()
    await capture(follower, '01-following-post')
    await button(other, 'Notify me when an activity is published').click()
    await button(other, 'Stop notifications').click()
    await expect(button(other, 'Notify me when an activity is published')).toBeVisible()

    const publication = { title, kind: 'sports', county_id: 'us-ny-queens', source_post_id: postId,
      starts: new Date(Date.now() + 35_000).toISOString(), place: 'Queens Sports Hall, Court 2',
      capacity: 4, note: 'Bring a racket.', key: randomUUID() }
    const published = await hostContext.request.post('/api/activities', { data: publication })
    expect(published.status()).toBe(201)
    const { id } = await published.json() as { id: string }
    const repeated = await hostContext.request.post('/api/activities', { data: publication })
    expect(repeated.status()).toBe(201)
    expect((await repeated.json()).id).toBe(id)
    const activityApi = '/api/activities/' + id
    await follower.goto('/#/inbox')
    const notice = follower.getByRole('button', { name: new RegExp(title + '.*Activity published from a post you follow') })
    await expect(notice.getByText('Unread')).toBeVisible()
    await expect(notice).toHaveCount(1)
    await capture(follower, '02-publication-inbox')
    await notice.click()
    await expect(follower).toHaveURL(new URL('/#/inbox/' + id, baseURL).href)
    await expect(follower.getByText('0 registered · 4 spots left')).toBeVisible()
    await button(follower, 'Join').click()
    await expect(follower.getByText('Registration confirmed.')).toBeVisible()
    await other.goto('/#/inbox')
    await expect(other.getByText('No updates yet.')).toBeVisible()

    await expect.poll(async () => (await (await hostContext.request.get(activityApi)).json()).started, { timeout: 50_000 })
      .toBe(true)
    await host.goto('/#/mine/' + id + '?tab=organized')
    await button(host, 'Record outcome').click()
    const outcome = host.getByRole('region', { name: 'Activity outcome' })
    await outcome.getByRole('combobox', { name: 'Outcome', exact: true }).selectOption('held')
    await outcome.getByLabel('Summary (optional)').fill(summary)
    await button(host, 'Save outcome').click()
    await expect(outcome.getByText(summary)).toBeVisible()
    await follower.goto('/#/mine')
    const history = follower.getByRole('region', { name: 'History', exact: true })
    await expect(history.getByRole('article', { name: title }).getByText('Held', { exact: true })).toBeVisible()
    await history.getByRole('button', { name: new RegExp(title) }).click()
    await expect(follower.getByRole('region', { name: 'Activity outcome' }).getByText(summary)).toBeVisible()
    await expect(button(follower, 'Record outcome')).toHaveCount(0)
    await capture(host, '03-activity-outcome')

    await button(host, 'Plan next activity').click()
    await expect(host.getByLabel('Activity title')).toHaveValue(title)
    await expect(host.getByLabel('Start time')).toHaveValue('')
    const newTitle = 'Next Queens badminton session'
    await host.getByLabel('Activity title').fill(newTitle)
    const nextStart = await host.evaluate(() => {
      const date = new Date(Date.now() + 5 * 86_400_000)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    })
    await host.getByLabel('Start time').fill(nextStart)
    await host.getByRole('combobox', { name: 'Visibility' }).selectOption('invite_only')
    await host.getByRole('checkbox', { name: new RegExp(followerUsername) }).check()
    await button(host, 'Preview activity').click()
    await capture(host, '04-next-activity-preview')
    await button(host, 'Publish').click()
    await expect(host.getByRole('heading', { name: newTitle, exact: true, level: 1 })).toBeVisible()
    const nextId = new URL(host.url()).hash.split('?')[0].split('/').at(-1)
    expect(nextId).not.toBe(id)
    const next = await (await hostContext.request.get('/api/activities/' + nextId)).json()
    expect(next).toMatchObject({ registration: null, active_count: 0, outcome: null, outcome_summary: null, visibility: 'invite_only' })
    expect((await otherContext.request.get('/api/activities/' + nextId)).status()).toBe(404)
    expect(await (await followerContext.request.get(activityApi)).json()).toMatchObject({ outcome: 'held', registration: 'joined' })
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
