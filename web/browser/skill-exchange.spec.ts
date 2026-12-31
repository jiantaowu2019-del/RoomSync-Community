import { randomBytes } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/skill-exchange'
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const county = (page: Page) => page.getByRole('combobox', { name: 'County', exact: true })
const inbox = (page: Page) => button(page, /^Inbox\b/)

async function signIn(page: Page, account: 'Casey' | 'Zhou' | 'Lin') {
  const suffix = randomBytes(5).toString('hex')
  const registered = await page.request.post('/api/accounts', {
    data: { username: 'exchange-' + account.toLowerCase() + '-' + suffix,
      name: account, password: randomBytes(20).toString('base64url') },
  })
  expect(registered.status()).toBe(201)
  await page.goto('/')
  await button(page, 'Skill Exchange').click()
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
  await county(page).selectOption('us-ny-queens')
}

async function publish(page: Page, teach: string, learn: string) {
  await button(page, 'New skill listing').click()
  const form = page.getByRole('form', { name: 'New skill listing' })
  await form.getByLabel('I can teach').fill(teach)
  await form.getByLabel('I want to learn').fill(learn)
  await form.getByLabel('Description').fill('A short practice session for beginners.')
  await button(page, 'Publish listing').click()
  await expect(page.getByRole('heading', { name: 'Skill listing', exact: true })).toBeVisible()
  return page.url()
}

async function send(page: Page, listing: string, note: string) {
  await page.goto(listing)
  await button(page, 'Request an exchange').click()
  await page.getByLabel('Private note').fill(note)
  await button(page, 'Send request').click()
  await expect(page.getByText('Pending', { exact: true })).toBeVisible()
  return page.url()
}

test('skill exchange is county scoped with private requests, decisions and Inbox counts', async ({ browser, baseURL }) => {
  const owner = await browser.newContext({ baseURL, viewport: { width: 1024, height: 850 } })
  const requester = await browser.newContext({ baseURL, viewport: { width: 390, height: 850 } })
  const bystander = await browser.newContext({ baseURL })
  try {
    const [casey, zhou, lin] = await Promise.all([owner.newPage(), requester.newPage(), bystander.newPage()])
    await Promise.all([signIn(casey, 'Casey'), signIn(zhou, 'Zhou'), signIn(lin, 'Lin')])
    const teach = 'Tennis fundamentals'
    const learn = 'Watercolor basics'
    const listing = await publish(casey, teach, learn)
    const listingHash = new URL(listing).hash
    await county(lin).selectOption('us-ny-nassau')
    const nassau = await publish(lin, 'Pencil sketching', 'Basketball passing')
    await county(zhou).selectOption('us-ny-nassau')
    await expect(zhou.locator(`a[href="${new URL(nassau).hash}"]`)).toBeVisible()
    await expect(zhou.locator(`a[href="${listingHash}"]`)).toHaveCount(0)
    await county(zhou).selectOption('us-ny-queens')
    await zhou.locator(`a[href="${listingHash}"]`).click()
    await expect(zhou.getByText(learn, { exact: true })).toBeVisible()
    expect(await zhou.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await zhou.screenshot({ path: `${evidence}/listing-390.png`, fullPage: true })

    const before = await (await lin.request.get('/api/inbox')).json()
    await send(zhou, listing, 'This request will be withdrawn.')
    await inbox(casey).click()
    const task = button(casey, /Zhou.*Skill exchange request/)
    await expect(task).toHaveCount(1)
    await button(zhou, 'Withdraw request').click()
    await expect(zhou.getByText('Withdrawn', { exact: true })).toBeVisible()
    await casey.reload()
    await expect(task).toHaveCount(0)

    const declined = await send(zhou, listing, 'I can bring brushes this weekend.')
    await casey.reload()
    await task.click()
    await expect(casey).toHaveURL(new RegExp(new URL(declined).hash + '\\?from=inbox$'))
    await expect(casey.getByText('I can bring brushes this weekend.', { exact: true })).toBeVisible()
    await button(casey, 'Decline request').click()
    await expect(casey.getByText('Declined', { exact: true })).toBeVisible()
    await inbox(zhou).click()
    await button(zhou, /Casey.*Exchange request declined/).click()
    await expect(zhou.getByText('Declined', { exact: true })).toBeVisible()

    const note = 'I can bring watercolor paper on Sunday.'
    const accepted = await send(zhou, listing, note)
    await lin.goto(accepted)
    await expect(lin.getByRole('alert')).toHaveText('Exchange request not found.')
    await expect(lin.getByText(note, { exact: true })).toHaveCount(0)
    await inbox(lin).click()
    await expect(lin.getByText('No pending actions.', { exact: true })).toBeVisible()
    await expect(lin.getByText('No updates yet.', { exact: true })).toBeVisible()
    expect(await (await lin.request.get('/api/inbox')).json()).toEqual(before)

    await inbox(casey).click()
    await task.click()
    await expect(casey.getByText(note, { exact: true })).toBeVisible()
    await casey.screenshot({ path: `${evidence}/owner-request-1024.png`, fullPage: true })
    await button(casey, 'Accept request').click()
    await expect(casey.getByText('Accepted', { exact: true })).toBeVisible()
    await link(casey, '← Back to Inbox').click()
    await expect(task).toHaveCount(0)
    await inbox(zhou).click()
    await button(zhou, /Casey.*Exchange request accepted/).click()
    await expect(zhou.getByText('Accepted', { exact: true })).toBeVisible()
    await zhou.setViewportSize({ width: 320, height: 850 })
    expect(await zhou.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await zhou.screenshot({ path: `${evidence}/accepted-320.png`, fullPage: true })
    const after = await (await lin.request.get('/api/inbox')).json()
    expect(after).toEqual(before)

    await casey.goto(listing)
    await link(casey, 'My exchanges').click()
    await casey.reload()
    await casey.locator(`a[href="${new URL(accepted).hash}"]`).click()
    await expect(casey.getByText('Accepted', { exact: true })).toBeVisible()
    await zhou.goto(listing)
    await button(zhou, 'View request · Accepted').click()
    await expect(zhou.getByText('Accepted', { exact: true })).toBeVisible()
  } finally {
    await Promise.all([owner.close(), requester.close(), bystander.close()])
  }
})
