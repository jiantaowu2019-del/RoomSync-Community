import { randomBytes } from 'node:crypto'
import { expect, test, type BrowserContext } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../work/unified-local'
const title = 'Queens tennis and court expenses'

async function register(context: BrowserContext, name: string, suffix: string) {
  const username = name.toLowerCase().replaceAll(' ', '-') + '-' + suffix
  const response = await context.request.post('/api/accounts', {
    data: { username, name, password: randomBytes(18).toString('hex') },
  })
  expect(response.status()).toBe(201)
  return username
}

test('one Community login connects a Guide place, an activity, and an authorized Ledger split', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({
    baseURL, viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York',
  })))
  const [organizer, guest, attendee] = contexts
  try {
    const suffix = randomBytes(4).toString('hex')
    const [, guestUsername] = await Promise.all([
      register(organizer, 'Unified Organizer', suffix),
      register(guest, 'Unified Guest', suffix),
      register(attendee, 'Unified Attendee', suffix),
    ])
    const [hostPage, guestPage, attendeePage] = await Promise.all(contexts.map(context => context.newPage()))
    await hostPage.goto('/#/guide')
    await hostPage.getByRole('button', { name: 'View Astoria Park Tennis Courts', exact: true }).click()
    await hostPage.getByRole('button', { name: 'Plan an activity here', exact: true }).click()
    await expect(hostPage.getByLabel('Public meeting location')).toHaveValue(/21st Street.*Hoyt Avenue/)
    await expect(hostPage.getByLabel('County')).toHaveValue('us-ny-queens')
    await hostPage.getByLabel('Activity title').fill(title)
    await hostPage.getByLabel('Start time').fill(new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16))
    await hostPage.getByLabel('Participant spots').fill('4')
    await hostPage.getByRole('button', { name: 'Preview activity', exact: true }).click()
    const [published] = await Promise.all([
      hostPage.waitForResponse(response => new URL(response.url()).pathname === '/api/activities'
        && response.request().method() === 'POST'),
      hostPage.getByRole('button', { name: 'Publish', exact: true }).click(),
    ])
    expect(published.status()).toBe(201)
    const { id } = await published.json()
    const activity = '/#/discover/' + id
    const billing = '/api/activities/' + id + '/billing'
    for (const page of [guestPage, attendeePage]) {
      await page.goto(activity)
      await page.getByRole('button', { name: 'Join', exact: true }).click()
      await expect(page.getByText('Registration confirmed.')).toBeVisible()
    }
    await hostPage.reload()
    const hostLedger = hostPage.getByRole('region', { name: 'Activity Ledger' })
    await hostLedger.getByRole('button', { name: 'Create activity ledger' }).click()
    await hostLedger.getByLabel('Registered attendee').selectOption(guestUsername)
    await hostLedger.getByRole('button', { name: 'Send ledger invitation' }).click()
    await expect(hostLedger.getByText(/Ledger invitation sent/)).toBeVisible()
    await guestPage.reload()
    const guestLedger = guestPage.getByRole('region', { name: 'Activity Ledger' })
    await guestLedger.getByRole('button', { name: 'Accept ledger invitation' }).click()
    await expect(guestLedger.getByText('You joined the activity ledger.')).toBeVisible()
    await hostPage.reload()

    await hostLedger.getByLabel('Expense description').fill('Court rental')
    await hostLedger.getByLabel('Amount (USD)').fill('40.00')
    const [created] = await Promise.all([
      hostPage.waitForResponse(response => new URL(response.url()).pathname === billing + '/expenses'
        && response.request().method() === 'POST'),
      hostLedger.getByRole('button', { name: 'Record expense' }).click(),
    ])
    expect(created.status()).toBe(201)
    const { id: expenseId } = await created.json()
    await guestPage.reload()
    await guestLedger.getByRole('button', { name: 'Court rental · $40.00', exact: true }).click()
    const split = guestLedger.getByRole('region', { name: 'Expense split' })
    await expect(split.getByText('Unified Guest · $20.00')).toBeVisible()
    await expect(split.getByText('Unified Organizer · $20.00')).toBeVisible()
    await guestPage.screenshot({ path: evidence + '/unified-authorized-split.png', fullPage: true })

    await attendeePage.reload()
    await expect(attendeePage.getByRole('heading', { name: title })).toBeVisible()
    const blocked = await attendee.request.get(billing + '/expenses/' + expenseId)
    expect(blocked.status()).toBe(404)
    expect((await attendee.request.get(billing)).status()).toBe(404)
    await expect(attendeePage.getByRole('region', { name: 'Activity Ledger' })).toHaveCount(0)
    await expect(attendeePage.getByText('Court rental', { exact: true })).toHaveCount(0)
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
