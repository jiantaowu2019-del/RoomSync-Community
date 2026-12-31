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

test('neighbors open, answer, solve and reopen a county question', async ({ browser, baseURL }) => {
  const author = await browser.newContext({ baseURL, viewport: { width: 390, height: 850 } })
  const responder = await browser.newContext({ baseURL })
  try {
    const [casey, zhou] = await Promise.all([author.newPage(), responder.newPage()])
    await Promise.all([signIn(casey, 'casey'), signIn(zhou, 'zhou')])
    const question = 'Where can I borrow a badminton racket near Queens?'
    const answer = 'Try the equipment desk at the recreation center.'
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
    await zhou.getByRole('link', { name: new RegExp(question.slice(0, -1)) }).first().click()
    await expect(zhou).toHaveURL(detail)
    await zhou.getByLabel('Your reply').fill(answer)
    await button(zhou, 'Post reply').click()
    await expect(zhou.getByText(answer, { exact: true })).toBeVisible()
    await expect(button(zhou, 'Accept answer')).toHaveCount(0)

    await casey.reload()
    await button(casey, 'Accept answer').click()
    await expect(casey.getByText('Accepted answer', { exact: true })).toBeVisible()
    await expect(casey.getByText('Solved', { exact: true })).toBeVisible()
    await casey.screenshot({ path: `${evidence}/solved-390.png`, fullPage: true })
    await casey.setViewportSize({ width: 320, height: 850 })
    expect(await casey.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await zhou.reload()
    await expect(zhou.getByText('Accepted answer', { exact: true })).toBeVisible()
    await zhou.screenshot({ path: `${evidence}/accepted-answer-desktop.png`, fullPage: true })
    await button(casey, 'Reopen question').click()
    await expect(casey.getByText('Open', { exact: true })).toBeVisible()
    await zhou.reload()
    await expect(zhou.getByText('Accepted answer', { exact: true })).toHaveCount(0)
    await expect(zhou.getByText(answer, { exact: true })).toBeVisible()
  } finally {
    await Promise.all([author.close(), responder.close()])
  }
})
