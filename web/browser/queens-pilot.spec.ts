import { expect, test } from '@playwright/test'

const place = 'Kissena Park Basketball Courts at 164th Street'
const address = '164th Street & Lithonia Avenue, Queens, NY'
const source = 'https://nycgovparks.org/parks/kissena-park/facilities/basketball'

test('Queens pilot has a real directory with source and map actions', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  const authenticated = await context.request.post('/api/session', {
    data: { account: 'casey', password: 'Casey-local-v1' },
  })
  expect(authenticated.status()).toBe(200)
  await page.goto('/#/guide')
  const cards = page.getByRole('article')
  await expect(cards).toHaveCount(3)
  await expect(page.getByText('Fictional sample venue', { exact: false })).toHaveCount(0)
  await page.getByRole('combobox', { name: 'County' }).selectOption('us-ny-kings')
  await expect(page.getByText('No matching places')).toBeVisible()
  await page.getByRole('combobox', { name: 'County' }).selectOption('us-ny-queens')
  await page.getByRole('button', { name: 'Basketball', exact: true }).click()
  await expect(cards).toHaveCount(1)
  await page.getByRole('button', { name: 'View ' + place, exact: true }).click()
  await expect(page.getByRole('heading', { name: place, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'NYC Parks source' })).toHaveAttribute('href', source)
  const lookup = new URL((await page.getByRole('link', { name: 'View on map' }).getAttribute('href'))!)
  expect(lookup.origin + lookup.pathname).toBe('https://www.google.com/maps/search/')
  expect(Object.fromEntries(lookup.searchParams)).toEqual({ api: '1', query: place + ', ' + address })
  const directions = new URL((await page.getByRole('link', { name: 'Get Directions' }).getAttribute('href'))!)
  expect(directions.origin + directions.pathname).toBe('https://www.google.com/maps/dir/')
  expect(directions.searchParams.get('destination')).toBe(address)
  await expect(page.getByText(/No community notes yet/)).toBeVisible()
  await page.screenshot({ path: (process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/pilot') + '/queens-source-390.png', fullPage: true })
})
