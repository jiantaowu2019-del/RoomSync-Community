import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const publicVenue = 'Harbor Test Courts & Gym'
const homeVenue = 'Imaginary Residences Gym'
const publicAddress = '9000 Imaginary Court #2, Queens Fixture, NY 00001'
const homeAddress = '9999 Fictional Apartment Lane, Queens Fixture, NY 00001'
const publicEvidence = 'https://parks.example/harbor-courts'
const homeEvidence = 'https://residences.example/resident-amenities'
const returnReason = 'The evidence describes a gym reserved for residents.'
const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/venue-review'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true })
const venueApi = '/api/local-guide/venues/'

test.use({ trace: 'off' })

async function login(page: Page, account: string, password: string, path = '/#/guide') {
  await page.goto(path)
  await page.getByLabel('Username').fill(account)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
  await expect(button(page, 'Sign out')).toBeVisible()
}

async function submit(page: Page, name: string, street: string, link: string, beforeSubmit?: () => Promise<void>) {
  await button(page, 'Add a place').click()
  await page.getByLabel('Venue name').fill(name)
  await page.getByRole('combobox', { name: 'Sport', exact: true }).selectOption('basketball')
  await page.getByLabel('County').selectOption('us-ny-queens')
  await page.getByLabel('Street address').fill(street)
  await page.getByLabel('City or neighborhood').fill('Queens Fixture')
  await page.getByLabel('New York ZIP code').fill('00001')
  await page.getByLabel('Evidence URL').fill(link)
  if (beforeSubmit) await beforeSubmit()
  await button(page, 'Submit for review').click()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(page.getByRole('status').getByText('Pending review')).toBeVisible()
  return new URL(page.url()).hash.split('submission-')[1]
}

async function openMap(context: BrowserContext, page: Page, expected: string) {
  const popup = context.waitForEvent('page')
  await page.getByRole('link', { name: 'View on map', exact: true }).click()
  const tab = await popup
  await expect(tab.getByText('Synthetic map navigation intercepted')).toBeVisible()
  const route = new URL(tab.url())
  expect(route.pathname).toBe('/maps/search/')
  expect(Object.fromEntries(route.searchParams)).toEqual({ api: '1', query: expected })
  expect(route.search).toContain('%26')
  expect(route.search).toContain('%23')
  await tab.close()
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.screenshot({ path: evidence + '/' + name + '.png' })
}

test('venue proposals and reports use private review, atomic publication, and exact visibility changes', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2, 3].map(index => browser.newContext({
    baseURL, viewport: index === 3 ? { width: 1160, height: 940 } : { width: 390, height: 900 },
    isMobile: index !== 3, hasTouch: index !== 3,
  })))
  const [ownerContext, reporterContext, thirdContext, reviewerContext] = contexts
  try {
    await Promise.all(contexts.map(context => context.route('https://www.google.com/maps/**', route =>
      route.fulfill({ status: 200, contentType: 'text/plain', body: 'Synthetic map navigation intercepted' }))))
    const [owner, reporter, third, reviewer] = await Promise.all(contexts.map(context => context.newPage()))
    await Promise.all([
      login(owner, 'casey', 'Casey-local-v1'), login(reporter, 'zhou', 'Zhou-local-v1'),
      login(third, 'lin', 'Lin-local-v1'), login(reviewer, 'guide-reviewer', 'Guide-reviewer-local-v1', '/#/reports'),
    ])
    const publicId = await submit(owner, publicVenue, '9000 Imaginary Court #2', publicEvidence,
      () => openMap(ownerContext, owner, publicVenue + ', ' + publicAddress))
    const privatePath = '/#/guide/submission-' + publicId
    await third.goto(privatePath)
    await expect(third.getByRole('alert')).toContainText('Submission not found.')
    await reporter.goto('/#/guide/' + publicId)
    await expect(reporter.getByRole('alert')).toContainText('Venue not found.')
    expect((await thirdContext.request.get(venueApi + publicId)).status()).toBe(404)
    const residentialId = await submit(owner, homeVenue, '9999 Fictional Apartment Lane', homeEvidence)
    await reviewer.getByRole('link', { name: 'Venue submissions', exact: true }).click()
    const residential = card(reviewer, homeVenue)
    await expect(residential.getByText(homeAddress, { exact: true })).toBeVisible()
    await expect(residential.getByRole('link', { name: homeEvidence })).toHaveAttribute('href', homeEvidence)
    await expect(residential.getByText('Queens County', { exact: true })).toBeVisible()
    await residential.scrollIntoViewIfNeeded()
    await capture(reviewer, '01-residential-review')
    await residential.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('return')
    await residential.getByLabel('Reviewer reason').fill(returnReason)
    await residential.getByRole('button', { name: 'Record venue decision' }).click()
    await expect(residential).toHaveCount(0)
    await owner.reload()
    await expect(owner.getByText(returnReason)).toBeVisible()
    await expect(button(owner, 'Correct and resubmit')).toBeVisible()
    await capture(owner, '02-residential-return')
    await third.goto('/#/guide/submission-' + residentialId)
    await expect(third.getByRole('alert')).toContainText('Submission not found.')
    await third.goto('/#/guide/' + residentialId)
    await expect(third.getByRole('alert')).toContainText('Venue not found.')

    const publicItem = card(reviewer, publicVenue)
    await expect(publicItem.getByText(publicAddress, { exact: true })).toBeVisible()
    await expect(publicItem.getByRole('link', { name: publicEvidence })).toHaveAttribute('href', publicEvidence)
    await publicItem.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('approve')
    await publicItem.getByRole('button', { name: 'Record venue decision' }).click()
    await expect(reviewer.getByText('Venue approved and published.')).toBeVisible()
    await owner.goto(privatePath)
    await expect(owner.getByRole('status').getByText('Approved')).toBeVisible()
    await button(owner, 'Open published venue').click()
    await expect(owner.getByRole('heading', { name: publicVenue })).toBeVisible()
    await button(owner, 'Save ' + publicVenue).click()
    await expect(button(owner, 'Save ' + publicVenue)).toHaveAttribute('aria-pressed', 'true')
    const published = '/#/guide/' + publicId
    await reporter.goto('/#/guide')
    await reporter.getByLabel('County').selectOption('us-ny-queens')
    await button(reporter, 'Basketball').click()
    await reporter.getByLabel('Search places').fill('9000 Imaginary')
    await expect(card(reporter, publicVenue)).toBeVisible()
    await expect(card(reporter, 'Astoria Riverside Courts')).toHaveCount(0)
    await button(reporter, 'View ' + publicVenue).click()
    await expect(reporter.getByRole('link', { name: 'Get Directions' })).toBeVisible()
    const directions = new URL((await reporter.getByRole('link', { name: 'Get Directions' }).getAttribute('href'))!)
    expect(directions.searchParams.get('destination')).toBe(publicAddress)

    const note = { topic: 'access', visit_date: '2025-04-14', body: 'Use the synthetic north gate.' }
    expect((await ownerContext.request.post(venueApi + publicId + '/notes', { data: note })).status()).toBe(201)
    expect((await thirdContext.request.post(venueApi + publicId + '/notes',
      { data: { ...note, body: 'The other court is open today.' } })).status()).toBe(201)
    await reporter.reload()
    const exactNote = reporter.getByRole('listitem').filter({ hasText: note.body })
    await exactNote.getByRole('button', { name: 'Report this note' }).click()
    const noteReport = reporter.getByRole('form', { name: 'Report this note' })
    await noteReport.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('misleading')
    await noteReport.getByRole('button', { name: 'Submit report' }).click()
    await expect(reporter.getByText('Report submitted.')).toBeVisible()
    await reviewer.goto('/#/reports/queue')
    const moderationNote = card(reviewer, 'Venue note by Casey')
    await expect(moderationNote.getByText(note.body)).toBeVisible()
    await moderationNote.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('hide')
    await moderationNote.getByLabel('Decision reason').fill('Synthetic note drew the wrong entrance.')
    await moderationNote.getByRole('button', { name: 'Record decision' }).click()
    await expect(moderationNote.getByText('Hidden', { exact: true })).toBeVisible()
    await owner.reload()
    await expect(owner.getByText('The other court is open today.')).toBeVisible()
    await expect(owner.getByText(note.body)).toHaveCount(0)
    await expect(owner.getByText('@zhou', { exact: false })).toHaveCount(0)
    await reporter.reload()
    await button(reporter, 'Report this place').click()
    const venueReport = reporter.getByRole('form', { name: 'Report this place' })
    await venueReport.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('wrong_location')
    await venueReport.getByRole('button', { name: 'Submit report' }).click()
    await expect(reporter.getByText('Report submitted.')).toBeVisible()
    await reviewer.reload()
    const moderationVenue = card(reviewer, 'Venue by Casey')
    await moderationVenue.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('hide')
    await moderationVenue.getByLabel('Decision reason').fill('The synthetic listing has an incorrect address.')
    await moderationVenue.getByRole('button', { name: 'Record decision' }).click()
    await expect(moderationVenue.getByText('Hidden', { exact: true })).toBeVisible()
    await expect(moderationVenue.getByRole('link', { name: publicEvidence })).toBeVisible()
    for (const [page, context] of [[owner, ownerContext], [reporter, reporterContext], [third, thirdContext]] as const) {
      await page.goto('/#/guide')
      await expect(page.getByText(/Places in Queens/)).toBeVisible()
      await expect(card(page, publicVenue)).toHaveCount(0)
      await button(page, 'Saved places').click()
      await expect(page.getByRole('heading', { name: 'Saved places', exact: true })).toBeVisible()
      await expect(page.getByText('Loading places…')).toHaveCount(0)
      await expect(card(page, publicVenue)).toHaveCount(0)
      expect((await (await context.request.get('/api/local-guide/saved')).json())
        .some((venue: { id: string }) => venue.id === publicId)).toBe(false)
      await page.goto(published)
      await expect(page.getByRole('alert')).toContainText('Venue not found.')
      await expect(page.getByText('The other court is open today.')).toHaveCount(0)
      expect((await context.request.get(venueApi + publicId)).status()).toBe(404)
    }
    await capture(third, '03-hidden-direct-link')
    await moderationVenue.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('restore')
    await moderationVenue.getByLabel('Decision reason').fill('Corrected the synthetic review decision.')
    await moderationVenue.getByRole('button', { name: 'Record decision' }).click()
    await expect(moderationVenue.getByText('Visible', { exact: true })).toBeVisible()
    await owner.goto('/#/guide/saved')
    await expect(card(owner, publicVenue)).toBeVisible()
    await capture(owner, '04-restored-save')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
