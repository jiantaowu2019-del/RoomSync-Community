import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/regions'
const titleQueens = 'Queens community picnic'
const titleBrooklyn = 'Brooklyn community picnic'

async function signIn(page: Page, username: 'casey' | 'zhou', url = '/') {
  await page.goto(url)
  await page.getByLabel('Demo account').selectOption(username)
  await page.getByLabel('Password').fill(username === 'casey' ? 'Casey-local-v1' : 'Zhou-local-v1')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

async function capture(page: Page, label: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: `${evidence}/${label}-${width}.png`, fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 850 })
}

test('regional discovery supports publication in two counties and public signup from a shared link', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, permissions: ['clipboard-read', 'clipboard-write'] })
  const guestContext = await browser.newContext({ baseURL })
  try {
    const host = await hostContext.newPage()
    const guest = await guestContext.newPage()
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
    const card = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(title) })
    await signIn(host, 'casey')
    await expect(host.getByRole('heading', { name: 'Discover' })).toBeVisible()
    const start = await host.evaluate(() => {
      const date = new Date(Date.now() + 5 * 86400000)
      date.setHours(16, 0, 0, 0)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    })
    let shared = ''
    for (const [title, county, countyName] of [
      [titleQueens, 'us-ny-queens', 'Queens County'],
      [titleBrooklyn, 'us-ny-kings', 'Kings County (Brooklyn)'],
    ]) {
      await button(host, '＋ Publish activity').click()
      await host.getByLabel('Activity title').fill(title)
      await host.getByLabel('Category').selectOption({ label: 'Food' })
      await host.getByLabel('Start time').fill(start)
      await host.getByLabel('Public meeting location').fill('Community Park, Main Gate')
      await host.getByLabel('Participant spots').fill('4')
      await host.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
      await host.getByRole('combobox', { name: 'County', exact: true }).selectOption(county)
      await button(host, 'Preview activity').click()
      await expect(host.getByText(countyName + ', New York', { exact: true })).toBeVisible()
      if (county === 'us-ny-queens') await capture(host, '01-region-publication-preview')
      await button(host, 'Publish').click()
      await expect(host.getByRole('heading', { name: title })).toBeVisible()
      await expect(host.getByText(countyName + ', New York', { exact: true })).toBeVisible()
      if (county === 'us-ny-queens') {
        await button(host, 'Share activity').click()
        await expect(host.getByText('Activity link copied.')).toBeVisible()
        shared = await host.evaluate(() => navigator.clipboard.readText())
      }
    }
    await button(host, 'Discover').click()
    await host.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
    await host.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-queens')
    await expect(card(host, titleQueens)).toBeVisible()
    await expect(card(host, titleBrooklyn)).toHaveCount(0)
    await capture(host, '02-queens-discovery')
    await host.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-kings')
    await expect(card(host, titleBrooklyn)).toBeVisible()
    await expect(card(host, titleQueens)).toHaveCount(0)
    const [nassau] = await Promise.all([
      host.waitForResponse(response => new URL(response.url()).searchParams.get('county_id') === 'us-ny-nassau'),
      host.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-nassau'),
    ])
    expect(nassau.ok()).toBe(true)
    expect((await nassau.json() as { county_id: string }[]).every(item => item.county_id === 'us-ny-nassau')).toBe(true)
    await expect(card(host, titleQueens)).toHaveCount(0)
    await expect(card(host, titleBrooklyn)).toHaveCount(0)
    await host.getByRole('combobox', { name: 'County', exact: true }).selectOption('')
    await expect(card(host, titleQueens)).toBeVisible()
    await expect(card(host, titleBrooklyn)).toBeVisible()
    await expect(host.getByText('Weekend Badminton')).toHaveCount(0)
    await button(host, 'Food').click()
    await expect(card(host, titleQueens)).toBeVisible()
    const [sports] = await Promise.all([
      host.waitForResponse(response => new URL(response.url()).searchParams.get('kind') === 'sports'),
      button(host, 'Sports').click(),
    ])
    expect(sports.ok()).toBe(true)
    expect((await sports.json() as { kind: string }[]).every(item => item.kind === 'sports')).toBe(true)
    await expect(card(host, titleQueens)).toHaveCount(0)
    await button(host, 'All').click()
    await host.getByRole('combobox', { name: 'State', exact: true }).selectOption('')
    await expect(host.getByText('Weekend Badminton', { exact: true })).toBeVisible()
    await signIn(guest, 'zhou', shared)
    await expect(guest).toHaveURL(shared)
    await expect(button(guest, 'Join')).toBeVisible()
    await button(guest, 'Join').click()
    await expect(guest.getByText('Registration confirmed.')).toBeVisible()
    await guest.reload()
    await expect(guest.getByText('Registered', { exact: true })).toBeVisible()
    await capture(guest, '03-public-county-activity-registered')
  } finally {
    await Promise.all([hostContext.close(), guestContext.close()])
  }
})
