import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/repeat-activity'
const postText = 'Would anyone like to play doubles in Queens?'
const originalTitle = 'Queens doubles meetup'
const repeatTitle = 'Queens doubles meetup next session'
const firstLocation = 'Queens Recreation Center, Court 2'
const updatedLocation = 'Queens Recreation Center, Court 4'
const mapUrl = 'https://www.openstreetmap.org/?mlat=40.74&mlon=-73.91'
const description = 'Bring indoor shoes.\n欢迎初学者。'
const note = 'Meet by the original check-in desk.'
const question = 'Can a beginner take part?'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const postLink = (page: Page) => page.getByRole('link', { name: /Would anyone like to play doubles in Queens/ })

test.use({ trace: 'off' })

async function signIn(page: Page, account: 'casey' | 'zhou' | 'lin') {
  await page.goto('/')
  await page.getByLabel('Demo account').selectOption(account)
  const fixturePassword = { casey: 'Casey-local-v1', zhou: 'Zhou-local-v1', lin: 'Lin-local-v1' }
  await page.getByLabel('Password', { exact: true }).fill(fixturePassword[account])
  await button(page, 'Sign in').click()
  await expect(heading(page, 'Discover')).toBeVisible()
}

async function acceptFriend(host: Page, recipient: Page, username: string) {
  const response = await host.request.post('/api/friends/requests', { data: { username } })
  expect(response.status()).toBe(201)
  const friends = await response.json() as { username: string; id: number; status: string }[]
  const friend = friends.find(item => item.username === username)!
  if (friend.status === 'pending') {
    const accepted = await recipient.request.patch('/api/friends/requests/' + friend.id,
      { data: { status: 'accepted' } })
    expect(accepted.status()).toBe(200)
  } else expect(friend.status).toBe('accepted')
}

async function showQueensPosts(page: Page) {
  await button(page, 'Local Posts').click()
  await select(page, 'State').selectOption('us-ny')
  await select(page, 'County').selectOption('us-ny-queens')
}

async function localStart(page: Page, daysAhead: number) {
  return page.evaluate(days => {
    const date = new Date(Date.now() + days * 86_400_000)
    date.setHours(16, 0, 0, 0)
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  }, daysAhead)
}

async function capture(page: Page, name: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 870 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.locator('main').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: evidence + '/repeat-' + name + '-' + width + '.png', fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 870 })
}

test('a public Queens activity can be repeated from history with a fresh private audience', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ baseURL })))
  try {
    const [host, guest, other] = await Promise.all(contexts.map(context => context.newPage()))
    await Promise.all([signIn(host, 'casey'), signIn(guest, 'zhou'), signIn(other, 'lin')])
    await acceptFriend(host, guest, 'zhou')
    await acceptFriend(host, other, 'lin')

    await Promise.all([showQueensPosts(host), showQueensPosts(guest)])
    await button(host, 'New local post').click()
    await host.getByLabel('Post text').fill(postText)
    await button(host, 'Publish post').click()
    await expect(host).toHaveURL(/\/#\/posts\/[0-9a-f]{32}$/)
    await expect(host.getByText(postText, { exact: true })).toBeVisible()
    const postUrl = host.url()
    const postId = new URL(postUrl).hash.split('/').at(-1)!
    await guest.reload()
    await showQueensPosts(guest)
    await postLink(guest).click()
    await guest.getByLabel('Your reply').fill('I can play on Sunday.')
    await button(guest, 'Post reply').click()

    await button(host, 'Create Activity').click()
    const sourceStart = await localStart(host, 4)
    await host.getByLabel('Activity title').fill(originalTitle)
    await host.getByLabel('Start time').fill(sourceStart)
    await host.getByLabel('Public meeting location').fill(firstLocation)
    await host.getByLabel('Participant spots').fill('4')
    await host.getByLabel('Map link (optional)').fill(mapUrl)
    await host.getByLabel('Description').fill(description)
    await button(host, 'Preview activity').click()
    await expect(host.getByText('Public activity linked to your local post')).toBeVisible()
    await button(host, 'Publish').click()
    await expect(button(host, 'View Activity')).toBeVisible()

    await guest.reload()
    await button(guest, 'View Activity').click()
    await expect(heading(guest, originalTitle)).toBeVisible()
    const publicUrl = guest.url()
    const originalId = new URL(publicUrl).hash.split('/').at(-1)!
    const originalApi = '/api/activities/' + originalId
    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.')).toBeVisible()
    await host.goto(publicUrl)
    await expect(heading(host, originalTitle)).toBeVisible()

    await button(host, 'Duplicate Activity').click()
    await expect(heading(host, 'Duplicate Activity')).toBeVisible()
    await host.getByLabel('Start time').fill(sourceStart)
    await select(host, 'Visibility').selectOption('public')
    await button(host, 'Preview activity').click()
    expect(await host.getByLabel('Start time').evaluate(input => (input as HTMLInputElement).validationMessage))
      .toContain('different start time')
    await button(host, 'Back').click()

    expect((await host.request.put(originalApi + '/pinned-note', { data: { body: note } })).status()).toBe(200)
    expect((await guest.request.post(originalApi + '/questions', { data: { body: question } })).status()).toBe(201)
    expect((await host.request.put(originalApi + '/ledger', { data: { group_id: 902 } })).status()).toBe(200)
    await button(host, 'Edit activity').click()
    await host.getByLabel('Public meeting location').fill(updatedLocation)
    await button(host, 'Review changes').click()
    await button(host, 'Save and notify 1').click()
    await expect(host.getByText('Activity updated. Notified 1 registered members.')).toBeVisible()

    await guest.reload()
    await button(guest, 'View my activities').click()
    const joinedCard = guest.getByRole('article', { name: originalTitle, exact: true })
    await expect(joinedCard.getByText('Schedule changed', { exact: true })).toBeVisible()
    await expect(joinedCard.getByText('View activity →', { exact: true })).toBeVisible()
    await capture(guest, '01-upcoming-with-unread-change')
    await joinedCard.getByRole('button', { name: 'View schedule changes', exact: true }).click()
    await expect(heading(guest, 'Activity Updates')).toBeVisible()
    const review = guest.getByRole('region', { name: 'Schedule update details' })
    await expect(review.getByText(firstLocation, { exact: true })).toBeVisible()
    await expect(review.getByText(updatedLocation, { exact: true })).toBeVisible()
    await button(guest, 'My Activities').click()
    await expect(joinedCard.getByText('Schedule changed', { exact: true })).toHaveCount(0)
    await expect(joinedCard.getByText('Registered', { exact: true })).toBeVisible()

    const source = await (await host.request.get(originalApi)).json() as { starts: string; active_count: number }
    const returnTime = new Date(Date.parse(source.starts) + 60_000)
    await Promise.all([host.clock.setFixedTime(returnTime), guest.clock.setFixedTime(returnTime)])
    await button(host, 'My Activities').click()
    await button(host, 'Organized').click()
    await host.reload()
    await expect(button(host, 'Organized')).toHaveAttribute('aria-pressed', 'true')
    const originalHistory = host.getByRole('region', { name: 'History' }).getByRole('article', { name: originalTitle })
    await expect(originalHistory.getByText('Registration closed')).toBeVisible()
    await capture(host, '02-organizer-history')
    await originalHistory.getByRole('button', { name: 'Duplicate Activity', exact: true }).click()

    await expect(host.getByLabel('Activity title')).toHaveValue(originalTitle)
    await expect(select(host, 'Category')).toHaveValue('sports')
    await expect(select(host, 'County')).toHaveValue('us-ny-queens')
    await expect(host.getByLabel('Public meeting location')).toHaveValue(updatedLocation)
    await expect(host.getByLabel('Map link (optional)')).toHaveValue(mapUrl)
    await expect(host.getByLabel('Description')).toHaveValue(description)
    await expect(host.getByLabel('Participant spots')).toHaveValue('4')
    await expect(host.getByLabel('Start time')).toHaveValue('')
    await expect(select(host, 'Visibility')).toHaveValue('')
    await capture(host, '03-duplicate-fresh-draft')
    const repeatStart = await localStart(host, 8)
    await host.getByLabel('Activity title').fill(repeatTitle)
    await host.getByLabel('Start time').fill(repeatStart)
    await button(host, 'Preview activity').click()
    await expect(heading(host, 'Duplicate Activity')).toBeVisible()
    expect(await select(host, 'Visibility').evaluate(element => (element as HTMLSelectElement).validity.valueMissing))
      .toBe(true)

    await select(host, 'Visibility').selectOption('invite_only')
    await button(host, 'Preview activity').click()
    await expect(host.getByRole('alert')).toContainText('Choose at least one accepted friend to invite.')
    const invited = host.getByRole('checkbox', { name: 'Zhou (@zhou)', exact: true })
    const uninvited = host.getByRole('checkbox', { name: 'Lin (@lin)', exact: true })
    await expect(invited).not.toBeChecked()
    await expect(uninvited).not.toBeChecked()
    await invited.check()
    await button(host, 'Preview activity').click()
    await expect(heading(host, 'Publication preview')).toBeVisible()
    await expect(host.getByText('Invitees · Zhou', { exact: true })).toBeVisible()
    await capture(host, '04-private-preview')
    await button(host, 'Back to editing').click()
    await expect(invited).toBeChecked()
    await expect(uninvited).not.toBeChecked()
    await expect(host.getByLabel('Start time')).toHaveValue(repeatStart)
    await button(host, 'Preview activity').click()
    await button(host, 'Publish').click()
    await expect(heading(host, repeatTitle)).toBeVisible()
    await expect(host.getByText('0 registered · 4 spots left')).toBeVisible()
    await expect(host.getByText('No pinned note yet.')).toBeVisible()
    await expect(host.getByText('No questions yet.')).toBeVisible()
    const privateId = new URL(host.url()).hash.split('?')[0].split('/').at(-1)!
    const privateApi = '/api/activities/' + privateId
    expect(privateId).not.toBe(originalId)
    const privateUrl = '/#/discover/' + privateId
    expect(await (await host.request.get(privateApi + '/ledger')).json()).toMatchObject({ link: null })
    expect(await (await host.request.get(privateApi + '/coordination')).json())
      .toEqual({ pinned_note: null, questions: [] })
    await capture(host, '05-new-private-activity')

    await button(guest, 'Invited').click()
    await guest.reload()
    await expect(button(guest, 'Invited')).toHaveAttribute('aria-pressed', 'true')
    const invitation = guest.getByRole('region', { name: 'Upcoming' }).getByRole('article', { name: repeatTitle })
    await expect(invitation.getByText('Review invitation →', { exact: true })).toBeVisible()
    await capture(guest, '06-invitation-return')
    await invitation.getByRole('button', { name: new RegExp(repeatTitle) }).click()
    await expect(heading(guest, repeatTitle)).toBeVisible()
    await expect(button(guest, 'Duplicate Activity')).toHaveCount(0)
    await expect(guest.getByText('0 registered · 4 spots left')).toBeVisible()
    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.')).toBeVisible()
    await button(guest, 'View my activities').click()
    await guest.reload()
    const upcoming = guest.getByRole('region', { name: 'Upcoming' })
    await expect(upcoming.getByRole('article', { name: repeatTitle }).getByText('Registered')).toBeVisible()
    await expect(guest.getByRole('region', { name: 'History' }).getByRole('article', { name: originalTitle })).toBeVisible()
    await capture(guest, '07-joined-and-original-history')

    await other.goto(postUrl)
    await expect(button(other, 'View Activity')).toBeVisible()
    await button(other, 'View Activity').click()
    await expect(heading(other, originalTitle)).toBeVisible()
    expect((await other.request.get(originalApi)).status()).toBe(200)
    await other.goto(privateUrl)
    await expect(other.getByRole('alert')).toContainText('Activity not found.')
    await expect(heading(other, repeatTitle)).toHaveCount(0)
    await expect(button(other, 'Join')).toHaveCount(0)
    for (const response of [await other.request.get(privateApi), await other.request.put(privateApi + '/registration'),
      await other.request.get(privateApi + '/coordination'), await other.request.get(privateApi + '/ledger')]) {
      expect(response.status()).toBe(404)
      expect(await response.json()).toEqual({ detail: 'Activity not found.' })
    }
    for (const route of ['/api/activities', '/api/activities?view=invited', '/api/updates']) {
      const rows = await (await other.request.get(route)).json() as { id: string; activity_id?: string }[]
      expect(rows.some(row => row.id === privateId || row.activity_id === privateId)).toBe(false)
    }
    await capture(other, '08-uninvited-friend')

    expect(await (await host.request.get(originalApi)).json()).toEqual(source)
    expect(await (await host.request.get('/api/local-posts/' + postId)).json()).toMatchObject({ activity_id: originalId })
    expect(await (await host.request.get(originalApi + '/coordination')).json())
      .toMatchObject({ pinned_note: note, questions: [{ body: question }] })
    expect(await (await host.request.get(originalApi + '/ledger')).json()).toMatchObject({ link: { group_id: 902 } })
    const updates = await (await guest.request.get('/api/updates')).json() as { activity_id: string; read_at: string | null }[]
    expect(updates.some(update => update.activity_id === privateId)).toBe(false)
    expect(updates.find(update => update.activity_id === originalId)?.read_at).toBeTruthy()
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
