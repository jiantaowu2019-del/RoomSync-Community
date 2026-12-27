import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/local-posts'
const question = '周末有人想打羽毛球吗'
const answer = 'I can play on Sunday. Let me know when you pick a time.'
const activityTitle = 'Queens Sunday doubles'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const postLink = (page: Page) => page.getByRole('link', { name: new RegExp(question) })

async function signIn(page: Page, account: 'casey' | 'zhou') {
  await page.goto('/')
  await page.getByLabel('Demo account').selectOption(account)
  await page.getByLabel('Password').fill(account === 'casey' ? 'Casey-local-v1' : 'Zhou-local-v1')
  await button(page, 'Sign in').click()
  await expect(page.getByRole('heading', { name: 'Discover', exact: true })).toBeVisible()
}

async function saveQueens(page: Page) {
  await select(page, 'State').selectOption('us-ny')
  await select(page, 'County').selectOption('us-ny-queens')
  await button(page, 'Use as my county').click()
  await expect(page.getByText('Your default county was saved.', { exact: true })).toBeVisible()
}

async function capture(page: Page, name: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.locator('main').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: `${evidence}/post-${name}-${width}.png`, fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 850 })
}

test('a Queens discussion becomes a public activity with an independent registration', async ({ browser, baseURL }) => {
  const organizer = await browser.newContext({ baseURL })
  const attendee = await browser.newContext({ baseURL })
  try {
    const [host, guest] = await Promise.all([organizer.newPage(), attendee.newPage()])
    await Promise.all([signIn(host, 'casey'), signIn(guest, 'zhou')])

    await button(host, 'Local Posts').click()
    await expect(host.getByText('Choose a state or county to browse local posts.', { exact: true })).toBeVisible()
    await saveQueens(host)
    await button(host, 'New local post').click()
    const composer = host.getByRole('region', { name: 'New local post' })
    await expect(composer.getByRole('combobox', { name: 'County' })).toHaveValue('us-ny-queens')
    await composer.getByLabel('Post text').fill(question)
    await button(host, 'Publish post').click()
    await expect(host.getByText(question, { exact: true })).toBeVisible()
    await expect(button(host, 'Create Activity')).toBeVisible()
    const postUrl = host.url()
    expect(postUrl).toMatch(/\/#\/posts\/[0-9a-f]{32}$/)

    await saveQueens(guest)
    await button(guest, 'Local Posts').click()
    await expect(select(guest, 'County')).toHaveValue('us-ny-queens')
    await expect(postLink(guest)).toBeVisible()
    await capture(guest, '01-queens-feed')
    await button(guest, 'Activities').click()
    await expect(select(guest, 'County')).toHaveValue('us-ny-queens')
    await button(guest, 'Local Posts').click()
    await guest.reload()
    await expect(select(guest, 'County')).toHaveValue('us-ny-queens')
    await postLink(guest).click()
    await expect(guest).toHaveURL(postUrl)
    await expect(button(guest, 'Create Activity')).toHaveCount(0)
    await expect(button(guest, 'View Activity')).toHaveCount(0)
    await guest.getByLabel('Your reply').fill(answer)
    await button(guest, 'Post reply').click()
    await expect(guest.getByRole('list', { name: 'Local post replies' }).getByText(answer)).toBeVisible()
    await capture(guest, '02-reply-before-publication')
    await button(guest, '← Back to Local Posts').click()
    await select(guest, 'County').selectOption('us-ny-nassau')
    await expect(guest.getByText('No posts in this county yet.', { exact: true })).toBeVisible()
    await expect(postLink(guest)).toHaveCount(0)
    await capture(guest, '03-other-county')
    await button(guest, 'Expand Area').click()
    await expect(select(guest, 'State')).toHaveValue('us-ny')
    await expect(select(guest, 'County')).toHaveValue('')
    await expect(postLink(guest)).toBeVisible()

    await host.reload()
    await expect(host.getByRole('list', { name: 'Local post replies' }).getByText(answer)).toBeVisible()
    await button(host, 'Create Activity').click()
    await expect(host.getByText('Queens County, New York', { exact: true })).toBeVisible()
    await host.getByLabel('Activity title').fill(activityTitle)
    const start = await host.evaluate(() => {
      const date = new Date(Date.now() + 6 * 86400000)
      date.setHours(15, 0, 0, 0)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    })
    await host.getByLabel('Start time').fill(start)
    await host.getByLabel('Public meeting location').fill('Queens Recreation Center, Court 2')
    await host.getByLabel('Participant spots').fill('4')
    await button(host, 'Preview activity').click()
    await expect(host.getByText('Public activity linked to your local post', { exact: true })).toBeVisible()
    await expect(host.getByText('Queens County, New York', { exact: true })).toBeVisible()
    await capture(host, '04-linked-activity-preview')
    await button(host, 'Back to editing').click()
    await expect(host.getByLabel('Activity title')).toHaveValue(activityTitle)
    await expect(host.getByLabel('Public meeting location')).toHaveValue('Queens Recreation Center, Court 2')
    await button(host, 'Preview activity').click()
    await button(host, 'Publish').click()
    await expect(host).toHaveURL(postUrl)
    await expect(button(host, 'View Activity')).toBeVisible()

    await postLink(guest).click()
    await expect(guest.getByRole('list', { name: 'Local post replies' }).getByText(answer)).toBeVisible()
    await expect(button(guest, 'View Activity')).toBeVisible()
    await capture(guest, '05-post-with-activity')
    await button(guest, 'View Activity').click()
    await expect(guest.getByRole('heading', { name: activityTitle })).toBeVisible()
    await expect(guest.getByText('0 registered · 4 spots left', { exact: true })).toBeVisible()
    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.', { exact: true })).toBeVisible()
    await button(guest, 'View my activities').click()
    await guest.reload()
    const activityCard = guest.getByRole('button', { name: new RegExp(activityTitle) })
    await expect(activityCard.getByText('Registered', { exact: true })).toBeVisible()
    await capture(guest, '06-registration-after-reload')

    await button(host, 'Withdraw post').click()
    await expect(host.getByText('Post withdrawn', { exact: true })).toBeVisible()
    await expect(host.getByRole('list', { name: 'Local post replies' }).getByText(answer)).toBeVisible()
    await expect(button(host, 'View Activity')).toBeVisible()
    await guest.goto(postUrl)
    await expect(guest.getByText('Post withdrawn', { exact: true })).toBeVisible()
    await expect(button(guest, 'Post reply')).toHaveCount(0)
    await button(guest, 'View Activity').click()
    await expect(guest.getByText('Registered', { exact: true })).toBeVisible()
  } finally {
    await Promise.all([organizer.close(), attendee.close()])
  }
})
