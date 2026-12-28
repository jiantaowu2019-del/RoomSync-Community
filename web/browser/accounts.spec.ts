import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/community-registration'
const title = 'Community ceramics workshop'
const privateTitle = 'Invite-only studio rehearsal'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test.use({ trace: 'off' })

function newAccount(username: string, name: string) {
  return { username, name, password: randomBytes(18).toString('base64url') }
}

type Account = ReturnType<typeof newAccount>

async function register(page: Page, account: Account) {
  await expect(page.getByRole('heading', { name: 'Create your Community account' })).toBeVisible()
  await page.getByLabel('Display name', { exact: true }).fill(account.name)
  await page.getByLabel('Username', { exact: true }).fill(account.username)
  await page.getByLabel('Password', { exact: true }).fill(account.password)
  await button(page, 'Create account').click()
}

async function registerFixture(context: BrowserContext, account: Account) {
  const response = await context.request.post('/api/accounts', { data: account })
  expect(response.status()).toBe(201)
}

async function capture(page: Page, label: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 860 })
    const contentWidth = await page.locator('main').evaluate(node => node.scrollWidth)
    expect(contentWidth).toBeLessThanOrEqual(width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: evidence + '/account-' + label + '-' + width + '.png', fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 860 })
}

test('two new Community accounts return to one public activity and join explicitly', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, permissions: ['clipboard-read', 'clipboard-write'] })
  const privateInvitee = await browser.newContext({ baseURL })
  const invitedVisitor = await browser.newContext({ baseURL })
  const directVisitor = await browser.newContext({ baseURL })
  const contexts = [hostContext, privateInvitee, invitedVisitor, directVisitor]
  try {
    const suffix = randomBytes(4).toString('hex')
    const hostUser = newAccount('studio-host-' + suffix, 'Jordan')
    const privateFriend = newAccount('studio-friend-' + suffix, 'Avery')
    const invitedUser = newAccount('invited-' + suffix, 'Morgan')
    const directUser = newAccount('signup-' + suffix, 'Riley')
    await Promise.all([registerFixture(hostContext, hostUser), registerFixture(privateInvitee, privateFriend)])
    const friendship = await hostContext.request.post('/api/friends/requests', { data: { username: privateFriend.username } })
    expect(friendship.status()).toBe(201)
    const [{ id: requestId }] = await friendship.json() as { id: number }[]
    expect((await privateInvitee.request.patch('/api/friends/requests/' + requestId,
      { data: { status: 'accepted' } })).status()).toBe(200)

    const sharedDraft = {
      kind: 'other', starts: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      place: 'Queens Arts Center, Studio B', capacity: 4, note: 'Materials are available in the studio.',
      county_id: 'us-ny-queens',
    }
    const publicResponse = await hostContext.request.post('/api/activities', {
      data: { ...sharedDraft, key: randomUUID(), title },
    })
    expect(publicResponse.status()).toBe(201)
    const publicActivity = await publicResponse.json() as { id: string }
    const privateResponse = await hostContext.request.post('/api/activities', {
      data: { ...sharedDraft, key: randomUUID(), title: privateTitle,
        visibility: 'invite_only', invitees: [privateFriend.username] },
    })
    expect(privateResponse.status()).toBe(201)
    const privateActivity = await privateResponse.json() as { id: string }
    const privatePath = '/#/discover/' + privateActivity.id

    const [host, invited, direct] = await Promise.all([hostContext.newPage(), invitedVisitor.newPage(), directVisitor.newPage()])
    await host.goto('/#/discover/' + publicActivity.id)
    await expect(host.getByRole('heading', { name: title })).toBeVisible()
    await expect(host.getByRole('heading', { name: 'Discussion', exact: true })).toBeVisible()
    await expect(button(host, 'Invite to Community')).toHaveCount(1)
    await button(host, 'Share activity').click()
    await expect(host.getByText('Activity link copied.', { exact: true })).toBeVisible()
    const activityLink = await host.evaluate(() => navigator.clipboard.readText())
    expect(new URL(activityLink).hash).toBe('#/discover/' + publicActivity.id)

    await button(host, 'Invite to Community').click()
    await button(host, 'Copy account invitation link').click()
    await expect(host.getByText('Account invitation link copied.', { exact: true })).toBeVisible()
    await capture(host, '01-invitation-created')
    const invitationUrl = await host.evaluate(() => navigator.clipboard.readText())
    expect(new URL(invitationUrl).origin).toBe(new URL(activityLink).origin)
    expect(/^#\/account-invite\/[A-Za-z0-9_-]{43}$/.test(new URL(invitationUrl).hash)).toBe(true)

    const publicUrlWithExternalReturn = new URL(activityLink)
    publicUrlWithExternalReturn.searchParams.set('next', 'https://outside.example/')
    await Promise.all([invited.goto(invitationUrl), direct.goto(publicUrlWithExternalReturn.href)])
    await expect(invited.getByText("You've been invited to RoomSync Community.")).toBeVisible()
    await capture(invited, '02-invited-signup')
    await expect(direct.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(direct.getByRole('heading', { name: title })).toHaveCount(0)
    await button(direct, 'Sign Up').click()
    await expect(direct.getByRole('heading', { name: 'Create your Community account' })).toBeVisible()
    await capture(direct, '03-self-signup')

    const visitorCases = [
      { page: invited, account: invitedUser, label: '04-invited-return' },
      { page: direct, account: directUser, label: '05-self-return' },
    ]
    for (const [index, { page, account, label }] of visitorCases.entries()) {
      await register(page, account)
      await expect(page).toHaveURL(activityLink)
      await expect(page.getByRole('heading', { name: title })).toBeVisible()
      await expect(page.getByText(index + ' registered · ' + (4 - index) + ' spots left', { exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Discussion', exact: true })).toBeVisible()
      await expect(button(page, 'Join')).toBeEnabled()
      await capture(page, label)
      await button(page, 'Join').click()
      await expect(page.getByText('Registration confirmed.', { exact: true })).toBeVisible()
      await button(page, 'View my activities').click()
      await page.reload()
      const card = page.getByRole('button', { name: new RegExp(title) })
      await expect(card.getByText('Registered', { exact: true })).toBeVisible()
      await button(page, 'Sign out').click()
      await page.getByLabel('Username', { exact: true }).fill(account.username)
      await page.getByLabel('Password', { exact: true }).fill(account.password)
      await button(page, 'Sign in').click()
      await expect(page.getByRole('heading', { name: 'My Activities', exact: true })).toBeVisible()
      await expect(card.getByText('Registered', { exact: true })).toBeVisible()
    }
    await capture(direct, '06-registration-after-sign-in')

    for (const page of [invited, direct]) {
      await page.goto(privatePath)
      await expect(page.getByRole('alert')).toContainText('Activity not found.')
      await expect(page.getByText(privateTitle, { exact: true })).toHaveCount(0)
      await expect(button(page, 'Join')).toHaveCount(0)
      const detail = await page.request.get('/api/activities/' + privateActivity.id)
      const join = await page.request.put('/api/activities/' + privateActivity.id + '/registration')
      for (const response of [detail, join]) {
        expect(response.status()).toBe(404)
        expect(await response.json()).toEqual({ detail: 'Activity not found.' })
      }
    }
    await capture(invited, '07-private-activity-unavailable')
    const allowedPath = '/api/activities/' + privateActivity.id
    expect((await privateInvitee.request.get(allowedPath)).status()).toBe(200)
    expect((await privateInvitee.request.put(allowedPath + '/registration')).status()).toBe(200)

    await button(invited, 'Sign out').click()
    await invited.goto(invitationUrl)
    await expect(invited.getByRole('alert')).toContainText('already used')
    await capture(invited, '08-used-invitation-recovery')
    await button(invited, 'Sign Up').click()
    await expect(invited.getByLabel('Display name', { exact: true })).toBeVisible()
    await expect(invited).toHaveURL(/\/#\/discover$/)
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
