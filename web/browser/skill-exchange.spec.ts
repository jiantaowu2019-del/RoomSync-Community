import { randomBytes } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/skill-exchange'
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const county = (page: Page) => page.getByRole('combobox', { name: 'County', exact: true })
const inbox = (page: Page) => button(page, /^Inbox\b/)
const itemId = (url: string) => new URL(url).hash.split('/').at(-1)!
const listingDescription = 'A short practice session for beginners.'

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
  await form.getByLabel('Description').fill(listingDescription)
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

async function holdDecision(page: Page, url: string) {
  let release = () => {}
  let writes = 0
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/skill-requests/' + itemId(url) + '/status', async route => {
    writes += 1
    await hold
    await route.continue()
  })
  return { release, writes: () => writes }
}

test('the owner reviews full proposals and decides inline without exposing requests to another member', async ({ browser, baseURL }) => {
  const owner = await browser.newContext({ baseURL, viewport: { width: 320, height: 850 } })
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
    const withdrawn = await send(zhou, listing, 'This request will be withdrawn.')
    await inbox(casey).click()
    const todo = casey.getByRole('region', { name: 'To Do' })
    const task = todo.getByRole('article', { name: 'Skill exchange request from Zhou' })
    const accept = task.getByRole('button', { name: 'Accept request' })
    const decline = task.getByRole('button', { name: 'Decline request' })
    await expect(task).toBeVisible()
    const stale = await holdDecision(casey, withdrawn)
    try {
      await accept.click()
      await expect(task.getByRole('status')).toHaveText('Saving decision…')
      await expect(decline).toBeDisabled()
      await button(zhou, 'Withdraw request').click()
      await expect(zhou.getByText('Withdrawn', { exact: true })).toBeVisible()
    } finally { stale.release() }
    await expect(todo.getByRole('alert')).toHaveText('This exchange request has already been resolved.')
    await expect(task).toHaveCount(0)
    await expect(todo.getByText('0 pending')).toBeVisible()
    expect((await (await zhou.request.get('/api/inbox')).json()).updates).toEqual([])

    const declined = await send(zhou, listing, 'I can bring brushes this weekend.')
    await casey.reload()
    await task.getByRole('button', { name: 'View request details' }).click()
    await expect(casey).toHaveURL(new RegExp(new URL(declined).hash + '\\?from=inbox$'))
    await expect(casey.getByText('I can bring brushes this weekend.', { exact: true })).toBeVisible()
    await link(casey, '← Back to Inbox').click()
    await expect(task.getByRole('button', { name: 'View request details' })).toBeFocused()
    await decline.click()
    await expect(todo.getByRole('status')).toHaveText('Exchange request declined.')
    await expect(casey).toHaveURL(/#\/inbox$/)
    await expect(task).toHaveCount(0)
    await expect(todo.getByText('0 pending')).toBeVisible()
    await inbox(zhou).click()
    const declineUpdate = button(zhou, /Casey.*Exchange request declined/)
    await expect(declineUpdate).toHaveCount(1)
    await declineUpdate.click()
    await expect(zhou.getByText('Declined', { exact: true })).toBeVisible()

    const note = 'I can bring watercolor paper, brushes, and a spare palette.\n\n' +
      'Sunday morning works for me. Could we start with twenty minutes of tennis practice?\n\n' +
      'Afterward I can show you how wet-on-wet washes work and share two exercises you can practice at home.'
    const accepted = await send(zhou, listing, note)
    expect((await lin.request.get('/api/skill-requests/' + itemId(accepted))).status()).toBe(404)
    expect((await (await lin.request.get('/api/skill-listings/' + itemId(listing))).json()).request).toBeNull()
    await lin.goto(accepted)
    await expect(lin.getByRole('alert')).toHaveText('Exchange request not found.')
    await expect(lin.getByText(note, { exact: true })).toHaveCount(0)
    await inbox(lin).click()
    await expect(lin.getByText('No pending actions.', { exact: true })).toBeVisible()
    await expect(lin.getByText('No updates yet.', { exact: true })).toBeVisible()
    expect(await (await lin.request.get('/api/inbox')).json()).toEqual(before)

    await inbox(casey).click()
    await expect(todo.getByText('1 pending')).toBeVisible()
    for (const text of [teach, learn, listingDescription]) await expect(task.getByText(text, { exact: true })).toBeVisible()
    const proposal = task.getByText(note)
    await expect(proposal).toHaveJSProperty('textContent', note)
    await expect(proposal).toHaveCSS('white-space', 'pre-wrap')
    expect(await casey.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    expect(await proposal.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await casey.screenshot({ path: `${evidence}/inline-inbox-320.png`, fullPage: true })
    const decision = await holdDecision(casey, accepted)
    try {
      await accept.dblclick()
      await expect(task.getByRole('status')).toHaveText('Saving decision…')
      await expect(accept).toBeDisabled()
      await expect(decline).toBeDisabled()
    } finally { decision.release() }
    await expect(todo.getByRole('status')).toHaveText('Exchange request accepted.')
    await expect(casey).toHaveURL(/#\/inbox$/)
    expect(decision.writes()).toBe(1)
    await expect(task).toHaveCount(0)
    await expect(todo.getByText('0 pending')).toBeVisible()
    await inbox(zhou).click()
    const acceptUpdate = button(zhou, /Casey.*Exchange request accepted/)
    await expect(acceptUpdate).toHaveCount(1)
    await acceptUpdate.click()
    await expect(zhou.getByText('Accepted', { exact: true })).toBeVisible()
    await zhou.setViewportSize({ width: 320, height: 850 })
    expect(await zhou.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await zhou.screenshot({ path: `${evidence}/accepted-320.png`, fullPage: true })
    const after = await (await lin.request.get('/api/inbox')).json()
    expect(after).toEqual(before)
    expect((await lin.request.get('/api/skill-requests/' + itemId(accepted))).status()).toBe(404)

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
