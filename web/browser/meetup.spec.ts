import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type FileChooser, type Page } from '@playwright/test'

const title = 'Queens badminton meet-up'
const point = 'East entrance · Court 4'
const recognition = 'Look for the blue racket bag by the court door.'
const venue = 'Queens Community Sports Center'
const map = 'https://www.google.com/maps?q=Queens+Community+Sports+Center'
const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/meetup'
const cardRegion = (page: Page) => page.getByRole('region', { name: 'Meet-up Card', exact: true })

test.use({ trace: 'off' })

async function signUp(context: BrowserContext, name: string, suffix: string) {
  const response = await context.request.post('/api/accounts', {
    data: { username: 'meetup-' + name.toLowerCase() + '-' + suffix, name, password: randomBytes(20).toString('base64url') },
  })
  expect(response.status()).toBe(201)
}

async function capture(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 0
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.screenshot({ path: evidence + '/meetup-' + name + '-' + width + '.png' })
}

async function syntheticVenue(page: Page, replacement = false) {
  const bitmap = await page.evaluate(second => {
    const canvas = document.createElement('canvas')
    canvas.width = 720
    canvas.height = 420
    const paint = canvas.getContext('2d')!
    paint.fillStyle = '#e5ecf2'
    paint.fillRect(0, 0, 720, 420)
    paint.fillStyle = '#b9866f'
    paint.fillRect(0, 28, 720, 340)
    paint.strokeStyle = '#cda791'
    paint.lineWidth = 2
    for (let row = 37; row < 364; row += 20) {
      paint.beginPath()
      paint.moveTo(0, row)
      paint.lineTo(720, row)
      for (let x = (row % 40) * 2 - 36; x < 720; x += 76) {
        paint.moveTo(x, row)
        paint.lineTo(x, row + 20)
      }
      paint.stroke()
    }
    paint.fillStyle = '#243745'
    paint.fillRect(198, 122, 324, 245)
    paint.fillStyle = second ? '#3e5f55' : '#345970'
    paint.fillRect(214, 137, 292, 230)
    paint.fillStyle = '#c4dbe5'
    paint.fillRect(232, 157, 104, 112)
    paint.fillRect(384, 157, 104, 112)
    paint.fillStyle = '#eaf1ee'
    paint.fillRect(214, 69, 292, 39)
    paint.fillStyle = '#233440'
    paint.font = 'bold 22px Arial'
    paint.textAlign = 'center'
    paint.fillText(second ? 'COURT 4 · SIDE DOOR' : 'COURT 4 · EAST ENTRANCE', 360, 96)
    paint.fillStyle = '#888d91'
    paint.fillRect(0, 367, 720, 53)
    return canvas.toDataURL('image/png').split(',')[1]
  }, replacement)
  return { name: 'synthetic-venue.png', mimeType: 'image/png', buffer: Buffer.from(bitmap, 'base64') }
}

test('registered members can find their venue and check in while the organizer manages arrivals and the photo', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, viewport: { width: 1024, height: 900 } })
  const zhouContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const linContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
  const contexts = [hostContext, zhouContext, linContext]
  try {
    const suffix = randomBytes(3).toString('hex')
    await Promise.all(contexts.map((context, index) => signUp(context, ['Casey', 'Zhou', 'Lin'][index], suffix)))
    const starts = new Date(Date.now() + 8 * 60_000).toISOString()
    const publish = await hostContext.request.post('/api/activities', {
      data: { title, kind: 'sports', starts, place: venue, map_url: map, county_id: 'us-ny-queens',
        capacity: 4, note: 'Bring a racket.', key: randomUUID() },
    })
    expect(publish.status()).toBe(201)
    const { id, meetup_today } = await publish.json()
    expect(meetup_today, 'Run this same-day scenario earlier than eight minutes before New York midnight.').toBe(true)
    const api = '/api/activities/' + id
    const direct = '/#/discover/' + id
    expect((await zhouContext.request.put(api + '/registration')).status()).toBe(200)
    const [host, zhou, lin] = await Promise.all(contexts.map(context => context.newPage()))
    await host.goto('/#/mine/' + id + '?tab=organized')
    const hostCard = cardRegion(host)
    await expect(hostCard.getByText('Meeting point pending')).toBeVisible()
    await hostCard.getByRole('button', { name: 'Edit meet-up details' }).click()
    await hostCard.getByLabel('Meeting point').fill(point)
    await hostCard.getByLabel('How to recognize you (optional)').fill(recognition)
    await hostCard.getByRole('button', { name: 'Save meet-up details' }).click()
    await expect(hostCard.getByText(point)).toBeVisible()
    await hostCard.getByRole('button', { name: 'Host Is Here' }).click()
    await expect(hostCard.getByText('Host Is Here', { exact: true })).toBeVisible()
    await expect(hostCard.getByText('Only you and registered participants can see it.')).toBeVisible({ timeout: 5_000 })
    await expect(hostCard.locator('input[type=file]')).toBeHidden()
    async function choosePhoto(label: string, file: Parameters<FileChooser['setFiles']>[0]) {
      const [picker] = await Promise.all([
        host.waitForEvent('filechooser'),
        hostCard.getByRole('button', { name: label, exact: true }).click(),
      ])
      await picker.setFiles(file)
    }
    await choosePhoto('Add photo', { name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid image') })
    await expect(hostCard.getByRole('alert')).toHaveText('Choose a readable still JPEG, PNG, or WebP image.')
    const venueFixture = await syntheticVenue(host)
    await choosePhoto('Add photo', venueFixture)
    const hostPhoto = hostCard.getByRole('img', { name: 'Venue landmark for the meeting point' })
    await expect(hostPhoto).toBeVisible()
    const photoUrl = (await hostPhoto.getAttribute('src'))!

    await zhou.goto('/#/mine')
    const entry = zhou.getByRole('region', { name: 'Upcoming' }).getByRole('article', { name: title })
    await expect(entry.getByText('Registered', { exact: true })).toBeVisible()
    await capture(zhou, '01-my-activities')
    await entry.getByRole('button', { name: 'Meet-up Card', exact: true }).click()
    const zhouCard = cardRegion(zhou)
    await expect(zhou.locator('#meet-up-card')).toBeFocused()
    await expect(zhouCard.getByText(point)).toBeVisible()
    await expect(zhouCard.getByText(recognition)).toBeVisible()
    await expect(zhouCard.getByText('Host Is Here')).toBeVisible()
    const zhouPhoto = zhouCard.getByRole('img', { name: 'Venue landmark for the meeting point' })
    await expect(zhouPhoto).toHaveJSProperty('naturalWidth', 720)
    await expect(zhouPhoto).toHaveAttribute('src', photoUrl)
    await expect(zhouPhoto).toBeInViewport({ ratio: 1 })
    await expect(zhouCard.getByRole('link', { name: 'Meet-up map' })).toHaveAttribute('href', map)
    await expect(zhouCard.getByRole('region', { name: 'Participant arrivals' })).toHaveCount(0)
    await capture(zhou, '02-participant-card')
    await zhouCard.getByRole('button', { name: "I'm Here", exact: true }).click()
    await expect(zhouCard.getByText('You are checked in')).toBeVisible()
    await capture(zhou, '03-participant-arrived')

    await host.reload()
    const arrivals = hostCard.getByRole('region', { name: 'Participant arrivals' })
    await expect(arrivals.getByText('Zhou · Here')).toBeVisible()
    await hostCard.scrollIntoViewIfNeeded()
    await capture(host, '04-host-arrivals')
    const afterArrival = await (await zhouContext.request.get(api)).json()
    expect(afterArrival).toMatchObject({ registration: 'joined', active_count: 1, outcome: null })
    expect(await (await zhouContext.request.get(api + '/meet-up')).json()).not.toHaveProperty('participants')

    await lin.goto(direct)
    await expect(lin.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(cardRegion(lin)).toHaveCount(0)
    await expect(lin.getByText(point)).toHaveCount(0)
    await expect(lin.getByRole('img', { name: 'Venue landmark for the meeting point' })).toHaveCount(0)
    expect((await linContext.request.get(api + '/meet-up')).status()).toBe(404)
    expect((await linContext.request.get(photoUrl)).status()).toBe(404)
    expect((await linContext.request.put(api + '/meet-up/arrival')).status()).toBe(404)
    await capture(lin, '05-public-visitor')
    await lin.goto(photoUrl)
    await expect(lin.getByText('Meet-up Card unavailable.')).toBeVisible()
    await lin.goto(direct)
    await lin.getByRole('button', { name: 'Join', exact: true }).click()
    const linCard = cardRegion(lin)
    await expect(linCard.getByRole('img', { name: 'Venue landmark for the meeting point' })).toHaveJSProperty('naturalWidth', 720)
    await expect(linCard.getByRole('region', { name: 'Participant arrivals' })).toHaveCount(0)
    await expect(linCard.getByText('Zhou · Here')).toHaveCount(0)
    expect(await (await linContext.request.get(api + '/meet-up')).json()).not.toHaveProperty('participants')
    await lin.getByRole('button', { name: 'Cancel registration', exact: true }).click()
    await lin.getByRole('button', { name: 'Confirm cancellation', exact: true }).click()
    await expect(linCard).toHaveCount(0)

    await choosePhoto('Replace photo', await syntheticVenue(host, true))
    await expect(hostPhoto).not.toHaveAttribute('src', photoUrl)
    await expect(hostPhoto).toHaveJSProperty('naturalWidth', 720)
    const changedPhotoUrl = (await hostPhoto.getAttribute('src'))!
    expect((await zhouContext.request.get(photoUrl)).status()).toBe(404)
    await hostCard.getByRole('button', { name: 'Remove venue photo' }).click()
    await expect(hostPhoto).toHaveCount(0)
    expect((await zhouContext.request.get(changedPhotoUrl)).status()).toBe(404)
    await choosePhoto('Add photo', venueFixture)
    await expect(hostPhoto).toBeVisible()
    const restoredPhotoUrl = (await hostPhoto.getAttribute('src'))!

    await zhou.getByRole('button', { name: 'Cancel registration', exact: true }).click()
    await zhou.getByRole('button', { name: 'Confirm cancellation', exact: true }).click()
    await expect(cardRegion(zhou)).toHaveCount(0)
    expect((await zhouContext.request.get(api + '/meet-up')).status()).toBe(404)
    expect((await zhouContext.request.get(restoredPhotoUrl)).status()).toBe(404)
    await host.reload()
    await expect(arrivals.getByText('No one has registered yet.')).toBeVisible()
    await zhou.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(cardRegion(zhou).getByRole('button', { name: "I'm Here", exact: true })).toBeVisible()
    await expect(cardRegion(zhou).getByText('You are checked in')).toHaveCount(0)
    const activity = await (await hostContext.request.get(api)).json()
    const newVenue = 'Queens Community Sports Center, east annex'
    const edited = { title, kind: 'sports', starts, place: newVenue, map_url: map,
      capacity: 4, note: 'Bring a racket.', county_id: 'us-ny-queens', revision: activity.revision, confirm: true }
    const schedule = await hostContext.request.patch(api, { data: edited })
    expect(schedule.status()).toBe(200)
    expect((await schedule.json()).notified).toBe(1)
    await zhou.goto('/#/inbox')
    await zhou.getByRole('button', { name: new RegExp(title + '.*Meeting location changed') }).click()
    await expect(zhou.getByText(venue, { exact: true })).toBeVisible()
    await expect(zhou.getByText(newVenue, { exact: true })).toBeVisible()
    expect((await hostContext.request.post(api + '/cancel')).status()).toBe(200)
    expect((await zhouContext.request.get(restoredPhotoUrl)).status()).toBe(404)
    expect((await hostContext.request.get(restoredPhotoUrl)).status()).toBe(404)
    await zhou.reload()
    await zhou.getByRole('button', { name: new RegExp(title + '.*Activity cancelled', 'i') }).click()
    await expect(zhou.getByText('The organizer cancelled this activity.')).toBeVisible()
    await expect(cardRegion(zhou)).toHaveCount(0)
    await expect(zhou.getByRole('button', { name: 'Remove venue photo' })).toHaveCount(0)
    await host.reload()
    await expect(cardRegion(host)).toHaveCount(0)
    await host.getByRole('button', { name: 'Remove venue photo' }).click()
    await expect(host.getByText('Venue photo removed.')).toBeVisible()
    await host.reload()
    await expect(host.getByText('You cancelled this activity.')).toBeVisible()
    await expect(host.getByRole('button', { name: 'Remove venue photo' })).toHaveCount(0)
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
