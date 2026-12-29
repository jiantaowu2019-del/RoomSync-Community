import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

test.use({ trace: 'off' })

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/cancellation-notices'
const title = 'Private badminton cancellation practice'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function account(context: BrowserContext, name: string, suffix: string) {
  const username = 'cancel-' + name.toLowerCase() + '-' + suffix
  const response = await context.request.post('/api/accounts', { data: {
    username, name, password: randomBytes(20).toString('base64url'),
  } })
  expect(response.status()).toBe(201)
  return username
}

async function capture(page: Page, name: string) {
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: evidence + '/cancellation-' + name + '-' + width + '.png', fullPage: true })
  }
}

test('only the currently registered participant gets the cancellation update and can open the original activity', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2, 3].map(() => browser.newContext({ baseURL })))
  const [organizer, attendee, withdrawn, outsider] = contexts
  try {
    const suffix = randomBytes(4).toString('hex')
    const [, joinedName, withdrawnName, outsiderName] = await Promise.all([
      account(organizer, 'Casey', suffix), account(attendee, 'Zhou', suffix),
      account(withdrawn, 'Lin', suffix), account(outsider, 'Jamie', suffix),
    ])
    for (const [context, username] of [[attendee, joinedName], [withdrawn, withdrawnName], [outsider, outsiderName]] as const) {
      const request = await organizer.request.post('/api/friends/requests', { data: { username } })
      expect(request.status()).toBe(201)
      const rows = await request.json() as { id: number; username: string }[]
      expect((await context.request.patch('/api/friends/requests/' + rows.find(row => row.username === username)!.id,
        { data: { status: 'accepted' } })).status()).toBe(200)
    }

    const published = await organizer.request.post('/api/activities', { data: {
      title, visibility: 'invite_only', invitees: [joinedName, withdrawnName], capacity: 4,
      starts: new Date(Date.now() + 29 * 86_400_000).toISOString(), place: 'Queens Sports Hall, Court 6',
      kind: 'sports', county_id: 'us-ny-queens', note: '', key: randomUUID(),
    } })
    expect(published.status()).toBe(201)
    const { id } = await published.json() as { id: string }
    const path = '/api/activities/' + id
    for (const context of [attendee, withdrawn]) {
      expect((await context.request.put(path + '/registration')).status()).toBe(200)
    }
    expect((await (await withdrawn.request.delete(path + '/registration')).json()).registration).toBe('withdrawn')
    const withdrawnBefore = await (await withdrawn.request.get('/api/inbox')).json()
    const outsiderBefore = await (await outsider.request.get('/api/inbox')).json()

    const [host, guest, former, other] = await Promise.all(contexts.map(context => context.newPage()))
    await Promise.all([host.goto('/#/mine/' + id), guest.goto('/#/inbox'), former.goto('/#/inbox'), other.goto('/#/inbox')])
    await button(host, 'Cancel activity').click()
    await expect(host.getByRole('region', { name: 'Confirm cancellation' })).toContainText('Inbox update')
    await button(host, 'Confirm cancellation').click()
    await expect(host.getByText('You cancelled this activity.', { exact: true })).toBeVisible()
    expect((await organizer.request.post(path + '/cancel')).status()).toBe(200)

    await guest.reload()
    const notice = guest.getByRole('button', { name: new RegExp(title + '.*Activity cancelled by organizer') })
    await expect(notice).toHaveCount(1)
    await expect(notice.getByText('Unread', { exact: true })).toBeVisible()
    await capture(guest, '01-inbox-unread')
    await notice.click()
    await expect(guest).toHaveURL(new URL('/#/inbox/' + id, baseURL).href)
    await expect(guest.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(guest.getByText('The organizer cancelled this activity.', { exact: true })).toBeVisible()
    await expect(button(guest, 'Join')).toHaveCount(0)
    await capture(guest, '02-cancelled-activity')
    await button(guest, '← Back to Inbox').click()
    await guest.reload()
    await expect(notice).toHaveCount(1)
    await expect(notice.getByText('Read', { exact: true })).toBeVisible()
    await expect((await (await attendee.request.get(path)).json())).toMatchObject({ cancelled: true, registration: 'joined' })

    for (const [page, context, before] of [[former, withdrawn, withdrawnBefore], [other, outsider, outsiderBefore]] as const) {
      await page.reload()
      await expect(page.getByText('No updates yet.', { exact: true })).toBeVisible()
      await expect(page.getByText(title, { exact: true })).toHaveCount(0)
      expect(await (await context.request.get('/api/inbox')).json()).toEqual(before)
    }
    await capture(former, '03-withdrawn-inbox')
    await other.goto('/#/inbox/' + id)
    await expect(other.getByRole('alert')).toContainText('Activity not found.')
    expect((await outsider.request.get(path)).status()).toBe(404)
    expect((await outsider.request.put(path + '/registration')).status()).toBe(404)
    await capture(other, '04-uninvited-link')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
