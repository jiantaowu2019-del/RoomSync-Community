import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const title = 'Queens waitlist practice'
const newPlace = 'Queens Sports Hall · East entrance'
const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/waitlist'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

test.use({ trace: 'off' })

async function member(context: BrowserContext, name: string, suffix: string) {
  const response = await context.request.post('/api/accounts', {
    data: { username: 'waitlist-' + name.toLowerCase() + '-' + suffix, name, password: randomBytes(20).toString('base64url') },
  })
  expect(response.status()).toBe(201)
}

async function queue(page: Page) {
  await button(page, 'Join waitlist').click()
  const consent = page.getByRole('checkbox', { name: /Register me automatically/ })
  await expect(consent).not.toBeChecked()
  await expect(button(page, 'Confirm waitlist')).toBeDisabled()
  await consent.check()
  await button(page, 'Confirm waitlist').click()
  await expect(region(page, 'Activity actions').getByText('Waitlisted', { exact: true })).toBeVisible()
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.screenshot({ path: evidence + '/' + name + '.png' })
}

test('public waitlist consent, reconfirmation and promotion work across independent member sessions', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  })))
  const [organizer, participant, leavingMember, waitingMember] = contexts
  try {
    const suffix = randomBytes(3).toString('hex')
    await Promise.all(contexts.map((context, index) => member(context, ['Casey', 'Zhou', 'Lin', 'Alex'][index], suffix)))
    const response = await organizer.request.post('/api/activities', {
      data: { title, place: 'Queens Sports Hall', kind: 'sports', capacity: 1, note: 'Bring a racket.',
        starts: new Date(Date.now() + 30 * 86_400_000).toISOString(), county_id: 'us-ny-queens', key: randomUUID() },
    })
    expect(response.status()).toBe(201)
    const id = (await response.json()).id
    const activity = '/#/discover/' + id
    const api = '/api/activities/' + id
    const [casey, zhou, lin, alex] = await Promise.all(contexts.map(context => context.newPage()))
    await zhou.goto(activity)
    await button(zhou, 'Join').click()
    await expect(zhou.getByText('Registration confirmed.')).toBeVisible()

    await lin.goto(activity)
    await queue(lin)
    await button(lin, 'Leave waitlist').click()
    await expect(lin.getByText('You left the waitlist.')).toBeVisible()
    await alex.goto(activity)
    await queue(alex)
    await expect(region(alex, 'Meet-up Card')).toHaveCount(0)
    expect((await waitingMember.request.get(api + '/meet-up')).status()).toBe(404)
    expect((await waitingMember.request.get(api + '/calendar.ics')).status()).toBe(403)
    await alex.goto('/#/mine?tab=waitlisted')
    await expect(region(alex, 'Upcoming').getByRole('article', { name: title }).getByText('Waitlisted', { exact: true })).toBeVisible()
    await capture(alex, 'waitlist-01-my-activities')

    await casey.goto('/#/mine/' + id + '?tab=organized')
    await button(casey, 'Edit activity').click()
    await casey.getByLabel('Public meeting location').fill(newPlace)
    await button(casey, 'Review changes').click()
    await expect(casey.getByText(/1 waitlisted members will need to confirm/)).toBeVisible()
    await button(casey, 'Save changes and notify').click()
    await expect(casey.getByText('Activity updated. Notified 1 registered members.')).toBeVisible()

    await alex.goto('/#/inbox')
    const pending = region(alex, 'To Do').getByRole('button', { name: /Queens waitlist practice.*Confirm new waitlist schedule/ })
    await expect(pending).toHaveCount(1)
    await capture(alex, 'waitlist-02-inbox-confirmation')
    await pending.click()
    await expect(region(alex, 'Activity time, location and capacity')).toContainText(newPlace)
    await capture(alex, 'waitlist-03-reconfirm')
    await button(alex, 'Confirm new schedule').click()
    await expect(region(alex, 'Activity actions').getByText('Waitlisted', { exact: true })).toBeVisible()
    await alex.goto('/#/inbox')
    await expect(region(alex, 'To Do').getByText('No pending actions.')).toBeVisible()
    await expect(region(alex, 'Updates').getByText('No updates yet.')).toBeVisible()
    await lin.goto('/#/inbox')
    await expect(region(lin, 'To Do').getByText('No pending actions.')).toBeVisible()
    await expect(region(lin, 'Updates').getByText('No updates yet.')).toBeVisible()

    await zhou.goto(activity)
    await button(zhou, 'Cancel registration').click()
    await button(zhou, 'Confirm cancellation').click()
    await expect(zhou.getByText(/Registration cancelled/).first()).toBeVisible()
    await alex.reload()
    const promotion = region(alex, 'Updates').getByRole('button', { name: /Queens waitlist practice.*registered from the waitlist/ })
    await expect(promotion).toHaveCount(1)
    await capture(alex, 'waitlist-04-promotion')
    await promotion.click()
    await expect(region(alex, 'Activity actions').getByText('Registered', { exact: true })).toBeVisible()
    await expect(region(alex, 'Meet-up Card')).toBeVisible()
    expect((await waitingMember.request.get(api + '/calendar.ics')).status()).toBe(200)
    await alex.goto('/#/mine')
    await expect(region(alex, 'Upcoming').getByRole('article', { name: title }).getByText('Registered', { exact: true })).toBeVisible()
    await lin.reload()
    await expect(region(lin, 'Updates').getByText('No updates yet.')).toBeVisible()
    const originalInbox = await (await participant.request.get('/api/inbox')).json()
    expect(originalInbox.updates.map((notice: { kind: string }) => notice.kind)).toEqual(['schedule'])
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
