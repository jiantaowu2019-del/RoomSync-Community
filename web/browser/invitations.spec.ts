import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/invitations'

async function capture(page: Page, label: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: `${evidence}/${label}-${width}.png`, fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 850 })
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })

async function signIn(page: Page, account: 'casey' | 'zhou' | 'lin') {
  await page.goto('/')
  await page.getByLabel('Demo account').selectOption(account)
  const password = { casey: 'Casey-local-v1', zhou: 'Zhou-local-v1', lin: 'Lin-local-v1' }
  await page.getByLabel('Password').fill(password[account])
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Discover' })).toBeVisible()
}

async function requestFriend(page: Page, username: string) {
  await page.getByLabel('Username', { exact: true }).fill(username)
  await button(page, 'Find user').click()
  await button(page, 'Send friend request').click()
  await expect(page.getByText('Friend request sent.', { exact: true })).toBeVisible()
}

test('only the specifically invited friend can view and join the invite-only activity', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, permissions: ['clipboard-read', 'clipboard-write'] })
  const guestContext = await browser.newContext({ baseURL })
  const otherContext = await browser.newContext({ baseURL })
  try {
    const [host, guest, other] = await Promise.all([hostContext.newPage(), guestContext.newPage(), otherContext.newPage()])
    await Promise.all([signIn(host, 'casey'), signIn(guest, 'zhou'), signIn(other, 'lin')])

    await button(other, 'Friends').click()
    await requestFriend(other, 'zhou')
    await button(guest, 'Friends').click()
    await button(guest, 'Decline Lin').click()
    await expect(guest.getByText('Friend request declined.', { exact: true })).toBeVisible()

    await button(host, 'Friends').click()
    await host.getByLabel('Username', { exact: true }).fill('Zhou')
    await button(host, 'Find user').click()
    await expect(host.getByText('Username not found.', { exact: true })).toBeVisible()
    await requestFriend(host, 'zhou')
    await requestFriend(host, 'lin')
    await Promise.all([guest.reload(), other.reload()])
    await Promise.all([button(guest, 'Accept Casey').click(), button(other, 'Accept Casey').click()])
    await expect(guest.getByText('Friend request accepted.', { exact: true })).toBeVisible()
    await expect(other.getByText('Friend request accepted.', { exact: true })).toBeVisible()
    await host.reload()
    const friends = host.getByRole('region', { name: 'Accepted friends' })
    await expect(friends.getByText('@zhou', { exact: true })).toBeVisible()
    await expect(friends.getByText('@lin', { exact: true })).toBeVisible()
    await capture(host, '01-organizer-accepted-friends')

    const title = 'Nassau friends dinner'
    await button(host, '＋ Publish activity').click()
    await host.getByLabel('Activity title').fill(title)
    await select(host, 'Category').selectOption({ label: 'Food' })
    const start = await host.evaluate(() => {
      const date = new Date(Date.now() + 8 * 86400000)
      date.setHours(18, 0, 0, 0)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    })
    await host.getByLabel('Start time').fill(start)
    await host.getByLabel('Public meeting location').fill('Nassau Community Hall')
    await select(host, 'State').selectOption('us-ny')
    await select(host, 'County').selectOption('us-ny-nassau')
    await host.getByLabel('Participant spots').fill('2')
    await select(host, 'Visibility').selectOption('invite_only')
    await button(host, 'Preview activity').click()
    await expect(host.getByText('Choose at least one accepted friend to invite.', { exact: true })).toBeVisible()
    await host.getByRole('checkbox', { name: 'Zhou (@zhou)', exact: true }).check()
    await expect(host.getByRole('checkbox', { name: 'Lin (@lin)', exact: true })).not.toBeChecked()
    await button(host, 'Preview activity').click()
    await expect(host.getByText('Invitees · Zhou', { exact: true })).toBeVisible()
    await capture(host, '02-explicit-invite-preview')
    await button(host, 'Publish').click()
    await expect(host.getByRole('heading', { name: title })).toBeVisible()
    await button(host, 'Share activity').click()
    await expect(host.getByText('Activity link copied.')).toBeVisible()
    const shared = await host.evaluate(() => navigator.clipboard.readText())
    const id = shared.split('/').at(-1)!
    const path = '/api/activities/' + id

    await button(guest, 'My Activities').click()
    await button(guest, 'Invited').click()
    await expect(guest.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    await capture(guest, '03-invitee-my-activities')
    await Promise.all([guest.goto(shared), other.goto(shared)])
    await expect(guest.getByRole('heading', { name: title })).toBeVisible()
    await expect(guest.getByText('0 registered · 2 spots left', { exact: true })).toBeVisible()
    await expect(button(guest, 'Join')).toBeVisible()
    await expect(button(guest, 'Decline invitation')).toBeVisible()
    await expect(other.getByRole('alert')).toContainText('Activity not found.')
    await expect(other.getByText(title, { exact: true })).toHaveCount(0)
    await expect(button(other, 'Join')).toHaveCount(0)
    expect((await other.request.get(path)).status()).toBe(404)
    expect((await other.request.get(path + '/coordination')).status()).toBe(404)
    expect((await other.request.put(path + '/registration')).status()).toBe(404)
    await capture(other, '04-uninvited-friend-unavailable')
    await button(other, 'Discover').click()
    await select(other, 'State').selectOption('us-ny')
    await select(other, 'County').selectOption('us-ny-nassau')
    await expect(other.getByText('No upcoming activities in this category.')).toBeVisible()
    await expect(other.getByText(title, { exact: true })).toHaveCount(0)

    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.', { exact: true })).toBeVisible()
    await expect(guest.getByText('Registered', { exact: true })).toBeVisible()
    await expect(guest.getByRole('heading', { name: /Roster/ })).toHaveCount(0)
    await capture(guest, '05-invited-friend-registered')

    await host.reload()
    await button(host, 'Edit activity').click()
    await host.getByLabel('Public meeting location').fill('Nassau Community Hall, Side Entrance')
    await button(host, 'Review changes').click()
    await button(host, 'Save and notify 1').click()
    await expect(host.getByText('Activity updated. Notified 1 registered members.')).toBeVisible()
    await guest.getByRole('button', { name: /Activity Updates/ }).click()
    await expect(guest.getByRole('button', { name: new RegExp(title) }).getByText('Unread', { exact: true })).toBeVisible()
    await other.getByRole('button', { name: /Activity Updates/ }).click()
    await expect(other.getByRole('heading', { name: 'Activity Updates' })).toBeVisible()
    await expect(other.getByText('Loading activity updates…')).toHaveCount(0)
    await expect(other.getByRole('button', { name: new RegExp(title) })).toHaveCount(0)
    const otherUpdates = await (await other.request.get('/api/updates')).json() as { activity_id: string }[]
    expect(otherUpdates.every(update => update.activity_id !== id)).toBe(true)

    await guest.goto(shared)
    await button(guest, 'Cancel registration').click()
    await button(guest, 'Confirm cancellation').click()
    await expect(guest.getByText('Registration cancelled. Your spot is available again.')).toBeVisible()
    await button(guest, 'Decline invitation').click()
    await expect(guest.getByText('You declined this invitation.', { exact: true })).toBeVisible()
    await expect(button(guest, 'Join')).toHaveCount(0)

    const published = await host.request.post('/api/activities', { data: {
      title: 'Nassau public dinner', starts: new Date(Date.now() + 10 * 86400000).toISOString(),
      kind: 'food', place: 'Nassau Public Hall', capacity: 3, note: '', county_id: 'us-ny-nassau', key: crypto.randomUUID(),
    } })
    expect(published.status()).toBe(201)
    await button(other, 'Discover').click()
    await other.getByRole('button', { name: /Nassau public dinner/ }).click()
    await button(other, 'Join').click()
    await expect(other.getByText('Registration confirmed.', { exact: true })).toBeVisible()
  } finally {
    await Promise.all([hostContext.close(), guestContext.close(), otherContext.close()])
  }
})
