import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'

const area = 'Queens County, New York'
const placeOnly = 'Queens Library, Entrance A & B #2'
const previousPlace = 'Community Sports Hall · East Entrance'
const currentPlace = '100-01 Example Avenue, Queens, NY 11368'
const suppliedMap = 'https://www.openstreetmap.org/?mlat=40.74&mlon=-73.84'
const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/directions'
const facts = (page: Page) => page.getByRole('region', { name: 'Activity time, location and capacity' })
const directions = (section: Locator) => section.getByRole('link', { name: 'Get Directions', exact: true })

test.use({ trace: 'off' })

async function createMember(context: BrowserContext, name: string, suffix: string) {
  const username = 'directions-' + name.toLowerCase() + '-' + suffix
  const response = await context.request.post('/api/accounts', {
    data: { username, name, password: randomBytes(20).toString('base64url') },
  })
  expect(response.status()).toBe(201)
  return username
}

function checkRoute(url: string, destination: string) {
  const route = new URL(url)
  expect(route.origin + route.pathname).toBe('https://www.google.com/maps/dir/')
  expect(Object.fromEntries(route.searchParams)).toEqual({ api: '1', destination })
}

async function checkLink(link: Locator, destination: string) {
  await expect(link).toBeVisible()
  const params = new URLSearchParams({ api: '1', destination })
  await expect(link).toHaveAttribute('href', 'https://www.google.com/maps/dir/?' + params)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
}

test('directions use the current official location with or without an organizer map', async ({ browser, baseURL }) => {
  const host = await browser.newContext({ baseURL })
  const guest = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const visitor = await browser.newContext({ baseURL })
  try {
    const suffix = randomBytes(3).toString('hex')
    const [, guestUsername] = await Promise.all([
      createMember(host, 'Casey', suffix), createMember(guest, 'Zhou', suffix), createMember(visitor, 'Lin', suffix),
    ])
    const template = { kind: 'sports', starts: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      county_id: 'us-ny-queens', capacity: 6, note: 'Bring a racket.' }
    const addressOnly = await host.request.post('/api/activities', {
      data: { ...template, title: 'Queens community practice', place: placeOnly, key: randomUUID() },
    })
    expect(addressOnly.status()).toBe(201)
    const { id: publicId } = await addressOnly.json()
    const phone = await guest.newPage()
    await phone.goto('/#/discover/' + publicId)
    await checkLink(directions(facts(phone)), placeOnly + ', ' + area)
    await expect(facts(phone).getByRole('link', { name: 'Open map', exact: true })).toHaveCount(0)
    await expect(directions(facts(phone))).toBeInViewport({ ratio: 1 })
    await phone.screenshot({ path: evidence + '/directions-01-address-only-390.png' })

    await guest.route('https://www.google.com/maps/dir/**', route => route.fulfill({
      status: 200, contentType: 'text/plain', body: 'Directions navigation captured',
    }))
    const newTab = guest.waitForEvent('page')
    await directions(facts(phone)).tap()
    const destinationTab = await newTab
    await expect(destinationTab.getByText('Directions navigation captured')).toBeVisible()
    checkRoute(destinationTab.url(), placeOnly + ', ' + area)
    await destinationTab.close()

    const friendRequest = await host.request.post('/api/friends/requests', { data: { username: guestUsername } })
    expect(friendRequest.status()).toBe(201)
    const [connection] = await friendRequest.json()
    expect((await guest.request.patch('/api/friends/requests/' + connection.id, { data: { status: 'accepted' } })).status()).toBe(200)
    const title = 'Private Queens court practice'
    const published = await host.request.post('/api/activities', {
      data: { ...template, title, place: previousPlace, map_url: suppliedMap,
        visibility: 'invite_only', invitees: [guestUsername], key: randomUUID() },
    })
    expect(published.status()).toBe(201)
    const { id: privateId } = await published.json()
    const api = '/api/activities/' + privateId
    await phone.goto('/#/discover/' + privateId)
    await checkLink(directions(facts(phone)), previousPlace + ', ' + area)
    await expect(facts(phone).getByRole('link', { name: 'Open map', exact: true })).toHaveAttribute('href', suppliedMap)
    await expect(phone.getByRole('region', { name: 'Meet-up Card', exact: true })).toHaveCount(0)
    await phone.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(phone.getByText('Registration confirmed.')).toBeVisible()
    await phone.goto('/#/mine')
    await phone.getByRole('article', { name: title }).getByRole('button', { name: 'Meet-up Card', exact: true }).click()
    const card = phone.getByRole('region', { name: 'Meet-up Card', exact: true })
    await checkLink(directions(card), previousPlace + ', ' + area)
    await expect(card.getByRole('link', { name: 'Meet-up map', exact: true })).toHaveAttribute('href', suppliedMap)
    await expect(directions(card)).toBeInViewport({ ratio: 1 })
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await phone.screenshot({ path: evidence + '/directions-02-meet-up-card-390.png' })

    const { revision } = await (await host.request.get(api)).json()
    const schedule = { ...template, title, place: currentPlace, map_url: suppliedMap, revision }
    const review = await host.request.patch(api, { data: schedule })
    expect(review.status()).toBe(200)
    expect((await review.json()).review.count).toBe(1)
    await phone.reload()
    await checkLink(directions(card), previousPlace + ', ' + area)
    const updated = await host.request.patch(api, { data: { ...schedule, confirm: true } })
    expect(updated.status()).toBe(200)
    expect((await updated.json()).notified).toBe(1)
    await phone.goto('/#/inbox')
    await phone.getByRole('button', { name: new RegExp(title + '.*Meeting location changed') }).click()
    await expect(phone.getByText(currentPlace, { exact: true })).toBeVisible()
    let resumeDetail = () => {}
    const detailGate = new Promise<void>(resolve => { resumeDetail = resolve })
    await phone.route('**' + api, async route => {
      await detailGate
      await route.continue()
    }, { times: 1 })
    try {
      await phone.getByRole('button', { name: 'View activity', exact: true }).click()
      await expect(directions(facts(phone))).toHaveCount(0)
    } finally { resumeDetail() }
    await checkLink(directions(facts(phone)), currentPlace)
    await expect(facts(phone).getByRole('link', { name: 'Open map', exact: true })).toHaveAttribute('href', suppliedMap)
    await phone.goto('/#/mine/' + privateId + '?focus=meet-up')
    await checkLink(directions(card), currentPlace)
    await expect(card.getByRole('link', { name: 'Meet-up map', exact: true })).toHaveAttribute('href', suppliedMap)
    await phone.screenshot({ path: evidence + '/directions-03-current-address-390.png' })

    const outsider = await visitor.newPage()
    await outsider.goto('/#/discover/' + privateId)
    await expect(outsider.getByRole('alert')).toContainText('Activity not found.')
    await expect(directions(facts(outsider))).toHaveCount(0)
    await expect(outsider.getByText(currentPlace, { exact: true })).toHaveCount(0)
    expect((await visitor.request.get(api)).status()).toBe(404)
  } finally {
    await Promise.all([host, guest, visitor].map(context => context.close()))
  }
})
