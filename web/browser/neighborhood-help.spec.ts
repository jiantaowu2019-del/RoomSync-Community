import { expect, test, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/neighborhood-help'

async function signIn(page: Page, account: 'casey' | 'zhou') {
  await page.goto('/')
  await page.getByLabel('Demo account').selectOption(account)
  await page.getByLabel('Password').fill(account === 'casey' ? 'Casey-local-v1' : 'Zhou-local-v1')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Neighborhood Help', exact: true }).click()
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('us-ny')
  await page.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-queens')
}

test('the second answer appears once above chronological replies and can reopen or be hidden', async ({ browser, baseURL }) => {
  const author = await browser.newContext({ baseURL, viewport: { width: 390, height: 850 } })
  const responder = await browser.newContext({ baseURL })
  const reviewer = await browser.newContext({ baseURL })
  try {
    const [casey, zhou] = await Promise.all([author.newPage(), responder.newPage()])
    await Promise.all([signIn(casey, 'casey'), signIn(zhou, 'zhou')])
    const question = 'Where can I borrow a badminton racket near Queens?'
    const first = 'Some recreation centers lend equipment.'
    const answer = 'Try the equipment desk at the recreation center.'
    const last = 'The desk is beside the main entrance.'
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
    await button(casey, 'Ask a question').click()
    await casey.getByLabel('Your question').fill(question)
    await button(casey, 'Publish question').click()
    await expect(casey.getByText(question, { exact: true })).toBeVisible()
    await expect(casey.getByText('Open', { exact: true })).toBeVisible()
    const detail = casey.url()

    await zhou.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-nassau')
    await expect(zhou.getByText('No questions in this county yet.')).toBeVisible()
    await zhou.getByRole('combobox', { name: 'County', exact: true }).selectOption('us-ny-queens')
    await zhou.locator(`a[href="${new URL(detail).hash}"]`).click()
    await expect(zhou).toHaveURL(detail)
    const replyList = (page: Page) => page.getByRole('list', { name: 'Local post replies' })
    const replyField = zhou.getByLabel('Your reply')
    for (const text of [first, answer, last]) {
      await replyField.fill(text)
      await button(zhou, 'Post reply').click()
      await expect(replyList(zhou).getByText(text, { exact: true })).toBeVisible()
      await expect(replyField).toHaveValue('')
    }
    await expect(button(zhou, 'Accept answer')).toHaveCount(0)
    const pin = (page: Page) => page.getByRole('region', { name: 'Accepted answer', exact: true })
    const target = (page: Page) => replyList(page).getByRole('listitem').filter({ hasText: answer })
    const replyAnchor = (await target(zhou).getAttribute('id'))!

    await casey.reload()
    expect(await replyList(casey).getByRole('listitem').nth(1).innerText()).toContain(answer)
    await target(casey).getByRole('button', { name: 'Accept answer' }).click()
    await expect(pin(casey).getByText('Accepted answer', { exact: true })).toBeVisible()
    await expect(pin(casey).getByText(answer, { exact: true })).toBeVisible()
    await expect(casey.getByText(answer, { exact: true })).toHaveCount(1)
    await expect(pin(casey).locator('time')).toBeVisible()
    await expect(pin(casey).getByText('Zhou', { exact: true })).toBeVisible()
    await expect(pin(casey).getByRole('button', { name: 'Report reply' })).toBeVisible()
    await expect(replyList(casey).getByRole('listitem')).toHaveCount(2)
    await expect(replyList(casey).getByRole('listitem').nth(0)).toContainText(first)
    await expect(replyList(casey).getByRole('listitem').nth(1)).toContainText(last)
    expect(await casey.locator('article + section').first().getAttribute('aria-label')).toBe('Accepted answer')
    await expect(casey.getByText('Solved', { exact: true })).toBeVisible()
    await casey.screenshot({ path: `${evidence}/solved-390.png`, fullPage: true })
    await casey.setViewportSize({ width: 320, height: 850 })
    expect(await casey.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await zhou.goto(detail + '/' + replyAnchor)
    await zhou.reload()
    await expect(pin(zhou).locator('#' + replyAnchor)).toBeFocused()
    await expect(zhou.getByText(answer, { exact: true })).toHaveCount(1)
    await expect(pin(zhou).getByRole('button', { name: 'Withdraw reply' })).toBeVisible()
    await zhou.screenshot({ path: `${evidence}/accepted-answer-desktop.png`, fullPage: true })
    await button(casey, 'Reopen question').click()
    await expect(casey.getByText('Open', { exact: true })).toBeVisible()
    await zhou.reload()
    await expect(pin(zhou)).toHaveCount(0)
    await expect(replyList(zhou).getByRole('listitem').nth(1)).toContainText(answer)
    await expect(target(zhou)).toBeFocused()

    await target(casey).getByRole('button', { name: 'Accept answer' }).click()
    await expect(pin(casey)).toBeVisible()
    const report = { post_id: new URL(detail).hash.split('/').at(-1), reply_id: Number(replyAnchor.slice(6)) }
    expect((await casey.request.post('/api/reports', { data: { ...report, reason: 'other' } })).status()).toBe(201)
    expect((await reviewer.request.post('/api/session', {
      data: { account: 'lin', password: 'Lin-local-v1' },
    })).status()).toBe(200)
    expect((await reviewer.request.post('/api/moderation/decisions', {
      data: { ...report, action: 'hide', reason: 'Hide the selected reply in this test.' },
    })).status()).toBe(201)
    await zhou.reload()
    await expect(zhou.getByText('Open', { exact: true })).toBeVisible()
    await expect(pin(zhou)).toHaveCount(0)
    await expect(zhou.getByText(answer, { exact: true })).toHaveCount(0)
    await expect(replyList(zhou).locator('#' + replyAnchor)).toBeFocused()
    await expect(replyList(zhou).locator('#' + replyAnchor)).toContainText('Reply unavailable')
  } finally {
    await Promise.all([author.close(), responder.close(), reviewer.close()])
  }
})
