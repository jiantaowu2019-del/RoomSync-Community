import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

test.use({ trace: 'off' })

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/inbox'
const title = 'Queens invitation-only badminton'
const oldPlace = 'Queens Sports Hall, Court 1'
const newPlace = 'Queens Sports Hall, Court 3'
const postText = 'Anyone in Queens up for badminton?'
const replyText = 'Sunday afternoon works for me.'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const todo = (page: Page) => page.getByRole('region', { name: 'To Do', exact: true })
const updates = (page: Page) => page.getByRole('region', { name: 'Updates', exact: true })
const inboxNav = (page: Page) => page.getByRole('navigation', { name: 'Activity navigation' }).getByRole('button', { name: /^Inbox/ })
const activityFacts = (page: Page) => page.getByRole('region', { name: 'Activity time, location and capacity' })

async function account(context: BrowserContext, role: string, suffix: string) {
  const username = 'inbox-' + role.toLowerCase() + '-' + suffix
  const result = await context.request.post('/api/accounts', {
    data: { username, name: role, password: randomBytes(20).toString('base64url') },
  })
  expect(result.status()).toBe(201)
  return username
}

async function friendRequest(from: BrowserContext, username: string) {
  const response = await from.request.post('/api/friends/requests', { data: { username } })
  expect(response.status()).toBe(201)
  const rows = await response.json() as { username: string; id: number }[]
  return rows.find(row => row.username === username)!.id
}

async function capture(page: Page, name: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 860 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.locator('main').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: evidence + '/inbox-' + name + '-' + width + '.png', fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 860 })
}

test('Inbox connects a local reply, friendship, private signup and schedule update without leaking to another friend', async ({ browser, baseURL }, testInfo) => {
  const contexts = await Promise.all([0, 1, 2].map(() => browser.newContext({ baseURL })))
  const [organizer, invited, outsider] = contexts
  try {
    const suffix = randomBytes(4).toString('hex')
    const [, zhouName, linName] = await Promise.all([
      account(organizer, 'Casey', suffix), account(invited, 'Zhou', suffix), account(outsider, 'Lin', suffix),
    ])
    const caseyToLin = await friendRequest(organizer, linName)
    expect((await outsider.request.patch('/api/friends/requests/' + caseyToLin,
      { data: { status: 'accepted' } })).status()).toBe(200)
    await friendRequest(invited, linName)
    const linPostResponse = await outsider.request.post('/api/local-posts', {
      data: { county_id: 'us-ny-queens', body: 'Looking for a book swap in Queens.' },
    })
    expect(linPostResponse.status()).toBe(201)
    const linPost = await linPostResponse.json() as { id: string }
    expect((await organizer.request.post('/api/local-posts/' + linPost.id + '/replies',
      { data: { body: 'I have books to share.' } })).status()).toBe(201)

    const [host, guest, lin] = await Promise.all(contexts.map(context => context.newPage()))
    await Promise.all([host.goto('/'), guest.goto('/'), lin.goto('/#/inbox')])
    await expect(todo(lin).getByText('1 pending')).toBeVisible()
    await expect(updates(lin).getByText('1 unread')).toBeVisible()
    const linApiBefore = await (await outsider.request.get('/api/inbox')).json()
    const linVisible = async () => ({
      todo: await todo(lin).innerText(), updates: await updates(lin).innerText(), nav: await inboxNav(lin).innerText(),
    })
    const linPageBefore = await linVisible()
    await capture(lin, '01-lin-before')
    async function assertLinUnchanged() {
      await lin.reload()
      await expect(todo(lin).getByText('1 pending')).toBeVisible()
      await expect(updates(lin).getByText('1 unread')).toBeVisible()
      const api = await (await outsider.request.get('/api/inbox')).json()
      const page = await linVisible()
      expect(api).toEqual(linApiBefore)
      expect(page).toEqual(linPageBefore)
      for (const privateText of [title, oldPlace, newPlace]) {
        expect(JSON.stringify(api)).not.toContain(privateText)
        await expect(lin.getByText(privateText, { exact: true })).toHaveCount(0)
      }
      return { api, page }
    }

    await button(host, 'Local Posts').click()
    await host.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
    await host.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-queens')
    await button(host, 'New local post').click()
    await host.getByLabel('Post text').fill(postText)
    await button(host, 'Publish post').click()
    await expect(host).toHaveURL(/\/#\/posts\/[a-f0-9]{32}$/)
    const postUrl = host.url()
    await guest.goto(postUrl)
    await guest.getByLabel('Your reply').fill(replyText)
    await button(guest, 'Post reply').click()
    await expect(guest.getByText('Reply posted.', { exact: true })).toBeVisible()

    await inboxNav(host).click()
    const replyUpdate = updates(host).getByRole('button', { name: /Zhou.*Reply to your local post/ })
    await expect(replyUpdate.getByText('Unread', { exact: true })).toBeVisible()
    await capture(host, '02-local-reply-update')
    await replyUpdate.focus()
    await host.keyboard.press('Enter')
    const target = host.locator('li[data-target]')
    await expect(target).toBeFocused()
    await expect(target.getByText(replyText)).toBeVisible()
    const targetId = (await target.getAttribute('id'))!.replace('reply-', '')
    await capture(host, '03-reply-target')
    await button(host, '← Back to Inbox').click()
    await expect(replyUpdate).toBeFocused()
    await expect(replyUpdate.getByText('Read', { exact: true })).toBeVisible()

    await button(host, 'Friends').click()
    await host.getByLabel('Username', { exact: true }).fill(zhouName)
    await button(host, 'Find user').click()
    await button(host, 'Send friend request').click()
    await expect(host.getByText('Friend request sent.', { exact: true })).toBeVisible()

    await inboxNav(guest).click()
    const friendTask = todo(guest).getByRole('button', { name: /Casey.*Friend request/ })
    await expect(friendTask).toBeVisible()
    await capture(guest, '04-friend-request')
    await friendTask.click()
    await expect(button(guest, 'Accept Casey')).toBeVisible()
    await button(guest, '← Back to Inbox').click()
    await expect(friendTask).toBeFocused()
    await expect(todo(guest).getByText('1 pending')).toBeVisible()
    await friendTask.click()
    await button(guest, 'Accept Casey').click()
    await expect(guest.getByText('Friend request accepted.', { exact: true })).toBeVisible()
    await button(guest, '← Back to Inbox').click()
    await expect(todo(guest).getByText('0 pending')).toBeVisible()

    await button(host, '＋ Publish activity').click()
    await host.getByLabel('Activity title').fill(title)
    const start = await host.evaluate(() => {
      const date = new Date(Date.now() + 30 * 86_400_000)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    })
    await host.getByLabel('Start time').fill(start)
    await host.getByLabel('Public meeting location').fill(oldPlace)
    await host.getByLabel('Participant spots').fill('4')
    await host.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
    await host.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-queens')
    await host.getByRole('combobox', { name: 'Visibility', exact: true }).selectOption('invite_only')
    await host.getByRole('checkbox', { name: /Zhou/ }).check()
    await expect(host.getByRole('checkbox', { name: /Lin/ })).not.toBeChecked()
    await button(host, 'Preview activity').click()
    await button(host, 'Publish').click()
    await expect(host).toHaveURL(/\/#\/mine\/[0-9a-f]{32}\?tab=organized$/)
    await expect(host.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible()
    const id = new URL(host.url()).hash.split('?')[0].split('/').at(-1)!
    const activity = '/api/activities/' + id
    const afterInvitation = await assertLinUnchanged()

    await guest.reload()
    const inviteTask = todo(guest).getByRole('button', { name: new RegExp(title) })
    await expect(inviteTask).toBeVisible()
    await capture(guest, '05-private-invitation')
    await inviteTask.click()
    await expect(activityFacts(guest).getByRole('definition').filter({ hasText: oldPlace })).toBeVisible()
    await expect(guest.getByText('0 registered · 4 spots left', { exact: true })).toBeVisible()
    await expect(button(guest, 'Join')).toBeEnabled()
    expect((await (await invited.request.get('/api/inbox')).json()).counts.todo).toBe(1)
    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.')).toBeVisible()
    const afterJoin = await assertLinUnchanged()
    await button(guest, '← Back to Inbox').click()
    await guest.reload()
    await expect(todo(guest).getByText('0 pending')).toBeVisible()
    await expect(inviteTask).toHaveCount(0)

    await host.reload()
    await expect(host.getByRole('heading', { name: 'Roster · 1 registered' })).toBeVisible()
    await button(host, 'Edit activity').click()
    await host.getByLabel('Public meeting location').fill(newPlace)
    await button(host, 'Review changes').click()
    await button(host, 'Save and notify 1').click()
    await expect(host.getByText('Activity updated. Notified 1 registered members.')).toBeVisible()
    const afterSchedule = await assertLinUnchanged()
    await capture(lin, '08-lin-after')
    await guest.reload()
    const schedule = updates(guest).getByRole('button', { name: new RegExp(title) })
    await expect(schedule.getByText('Unread', { exact: true })).toBeVisible()
    await schedule.click()
    const details = guest.getByRole('region', { name: 'Schedule update details' })
    await expect(details.getByText(oldPlace, { exact: true })).toBeVisible()
    await expect(details.getByText(newPlace, { exact: true })).toBeVisible()
    await expect(schedule.getByText('Read', { exact: true })).toBeVisible()
    await capture(guest, '06-official-location-update')
    await guest.goto('/#/updates/' + id)
    await expect(activityFacts(guest).getByRole('definition').filter({ hasText: newPlace })).toBeVisible()
    await button(guest, 'View my activities').click()
    await guest.reload()
    const joined = guest.getByRole('article', { name: title, exact: true })
    await expect(joined.getByText('Registered', { exact: true })).toBeVisible()
    await capture(guest, '07-registration-retained')
    expect((await (await invited.request.get('/api/inbox')).json()).counts).toEqual({ todo: 0, unread: 0 })

    const forbidden = await outsider.request.get(activity)
    expect(forbidden.status()).toBe(404)
    expect(await forbidden.json()).toEqual({ detail: 'Activity not found.' })
    expect((await outsider.request.put(activity + '/registration')).status()).toBe(404)
    await lin.goto('/#/updates/' + id)
    await expect(lin.getByRole('alert')).toContainText('Activity not found.')
    await expect(lin.getByText(title, { exact: true })).toHaveCount(0)
    await expect(button(lin, 'Join')).toHaveCount(0)
    await capture(lin, '09-private-link-unavailable')
    const comparison = JSON.stringify({
      before: { api: linApiBefore, page: linPageBefore }, afterInvitation, afterJoin, afterSchedule,
      privateDetail: 404, privateJoin: 404,
    }, null, 2)
    await writeFile(evidence + '/lin-privacy.json', comparison + '\n', 'utf8')
    await testInfo.attach('Lin privacy snapshots', { contentType: 'application/json', body: comparison })

    const postId = new URL(postUrl).hash.split('/').at(-1)
    expect((await invited.request.delete('/api/local-posts/' + postId + '/replies/' + targetId)).status()).toBe(200)
    await inboxNav(host).click()
    await updates(host).getByRole('button', { name: /Zhou.*Reply withdrawn/ }).click()
    await expect(target).toBeFocused()
    await expect(target.getByText('Reply withdrawn', { exact: true })).toBeVisible()
    await expect(target.getByText(replyText)).toHaveCount(0)
    await capture(host, '10-withdrawn-reply-target')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
