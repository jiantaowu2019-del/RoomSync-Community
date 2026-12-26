import { expect, test, type BrowserContext, type Page } from '@playwright/test'

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence'
const viewport = { width: 1024, height: 810 }
const phone = { width: 390, height: 844 }

async function signIn(context: BrowserContext, account: 'casey' | 'zhou') {
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('体验账号').selectOption(account)
  await page.getByLabel('体验密码').fill(account === 'casey' ? 'Casey-local-v1' : 'Zhou-local-v1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '发现活动' })).toBeVisible()
  return page
}

async function withinWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(await page.evaluate(() => {
    const main = document.querySelector('main')!
    return main.scrollWidth <= main.clientWidth
  })).toBeTruthy()
}

async function capture(page: Page, name: string, sizes = true) {
  for (const [label, size] of sizes ? [['desktop', viewport], ['phone', phone]] as const : [['phone', phone]] as const) {
    await page.setViewportSize(size)
    await withinWidth(page)
    await page.screenshot({ path: `${evidence}/${name}-${label}.png`, fullPage: true, animations: 'disabled' })
  }
  await page.setViewportSize({ width: 320, height: 780 })
  await withinWidth(page)
  await page.setViewportSize(sizes ? viewport : phone)
}

test('two members publish, join, reschedule, read and cancel against the local API', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL, viewport, colorScheme: 'light', timezoneId: 'America/New_York' })
  const guestContext = await browser.newContext({ baseURL, viewport: phone, colorScheme: 'light',
    timezoneId: 'America/New_York', hasTouch: true, isMobile: true })
  const [host, guest] = await Promise.all([signIn(hostContext, 'casey'), signIn(guestContext, 'zhou')])
  const expectedErrors: string[] = []
  for (const page of [host, guest]) page.on('pageerror', error => expectedErrors.push(error.message))
  const hostButton = (name: string) => host.getByRole('button', { name, exact: true })
  const guestButton = (name: string) => guest.getByRole('button', { name, exact: true })

  await expect(host.getByRole('heading', { name: '周末羽毛球' })).toBeVisible()
  await capture(host, '01-discover')
  await hostButton('桌游').click()
  await host.getByRole('button', { name: /周六桌游夜/ }).click()
  await expect(host.getByRole('heading', { name: '周六桌游夜' })).toBeVisible()
  await expect(hostButton('已满员')).toBeDisabled()
  await expect(hostButton('立即报名')).toHaveCount(0)
  await capture(host, '02-full-activity', false)
  await host.setViewportSize(viewport)

  await guestButton('发现活动').click()
  await guestButton('全部').click()
  await guest.getByRole('button', { name: /查看活动/ }).click()
  await guestButton('立即报名').focus()
  await guest.keyboard.press('Enter')
  await expect(guest.getByText('报名成功。')).toBeVisible()
  await guest.reload()
  await expect(guestButton('取消报名')).toBeVisible()
  await expect(guest.getByText(/6 人已报名 · 剩余 0 席/)).toBeVisible()
  await capture(guest, '03-signup', false)
  await guestButton('取消报名').click()
  await guestButton('确认取消').click()
  await expect(guest.getByText('已取消报名，名额已释放。')).toBeVisible()
  await guestButton('立即报名').click()
  await expect(guestButton('取消报名')).toBeVisible()

  await hostButton('＋ 发布活动').click()
  await hostButton('预览活动').click()
  await expect(host.getByLabel('活动名称')).toBeFocused()
  expect(await host.getByLabel('活动名称').evaluate((input: HTMLInputElement) => input.validationMessage)).toContain('活动名称')
  const title = '邻里咖啡晨会'
  await host.getByLabel('活动名称').fill(title)
  await host.getByLabel('活动类型').selectOption('聚餐')
  const [lunch] = (await (await host.request.get('/api/activities?view=hosted')).json()) as { starts: string; id: string }[]
  const newTime = await host.evaluate(starts => {
    const date = new Date(new Date(starts).getTime() + 48 * 60 * 60 * 1000)
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  }, lunch.starts)
  await host.getByLabel('开始时间').fill(newTime)
  await host.getByLabel('公共集合地点').fill('社区咖啡角')
  await host.getByLabel('开放报名名额').fill('2')
  await host.getByLabel('活动说明').fill('欢迎自带杯子。')
  await hostButton('预览活动').click()
  await expect(host.getByRole('heading', { name: '发布预览' })).toBeVisible()
  await capture(host, '04-publish-preview')
  await hostButton('返回编辑').click()
  await expect(host.getByLabel('活动名称')).toHaveValue(title)
  await hostButton('预览活动').click()
  await hostButton('确认发布').click()
  await expect(host.getByRole('heading', { name: title })).toBeVisible()
  await hostButton('← 返回我的活动').click()
  await expect(host.getByRole('button', { name: new RegExp(title) })).toBeVisible()
  await hostButton('发现活动').click()
  await hostButton('全部').click()
  await expect(host.getByRole('button', { name: new RegExp(title) })).toBeVisible()
  await hostButton('我的活动').click()
  await hostButton('我发起的').click()
  await host.getByRole('button', { name: /周日社区午餐/ }).click()
  await expect(host.getByRole('heading', { name: '报名名单 · 2 人' })).toBeVisible()
  await capture(host, '05-organizer-detail')
  await hostButton('编辑活动').click()
  await expect(host.getByLabel('活动名称')).toHaveAttribute('readonly', '')
  await expect(host.getByLabel('活动类型')).toBeDisabled()
  await host.getByLabel('开始时间').fill(newTime)
  await host.getByLabel('公共集合地点').fill('河畔社区中心 · 二楼露台')
  await hostButton('检查更改').click()
  await expect(host.getByRole('heading', { name: '确认活动变更' })).toBeVisible()
  await expect(host.getByText('原安排', { exact: true })).toHaveCount(2)
  await expect(host.getByText('新安排', { exact: true })).toHaveCount(2)
  await expect(hostButton('保存并通知 2 人')).toBeVisible()
  await capture(host, '06-organizer-change-review')
  await hostButton('返回编辑').click()
  await expect(host.getByLabel('公共集合地点')).toHaveValue('河畔社区中心 · 二楼露台')
  expect(await (await guest.request.get('/api/updates')).json()).toEqual([])
  expect((await (await guest.request.get('/api/activities/lunch')).json()).place).toBe('社区中心 · 公共餐区')
  await hostButton('检查更改').click()
  await hostButton('保存并通知 2 人').click()
  await expect(host.getByText('活动已更新，已通知 2 位报名成员。')).toBeVisible()
  await expect(host.getByRole('heading', { name: '报名名单 · 2 人' })).toBeVisible()
  await hostButton('活动通知').click()
  await expect(host.getByText('暂时没有活动通知。')).toBeVisible()

  await guest.getByRole('button', { name: /活动通知/ }).click()
  const update = guest.getByRole('button', { name: /周日社区午餐/ })
  await expect(update.getByText('未读', { exact: true })).toBeVisible()
  await capture(guest, '07-participant-unread')
  await update.click()
  await expect(update.getByText('已读', { exact: true })).toBeVisible()
  await expect(guest.getByText('社区中心 · 公共餐区')).toBeVisible()
  await expect(guest.getByText('河畔社区中心 · 二楼露台')).toBeVisible()
  await capture(guest, '08-participant-update')
  await guest.reload()
  await expect(update.getByText('已读', { exact: true })).toBeVisible()
  await update.click()
  await guestButton('查看活动').click()
  await expect(guest.getByText('已报名', { exact: true })).toBeVisible()
  await expect(guest.getByText('河畔社区中心 · 二楼露台')).toBeVisible()
  await expect(guest.getByRole('heading', { name: /报名名单/ })).toHaveCount(0)
  await capture(guest, '09-participant-retained-signup')
  await guestButton('取消报名').click()
  await guestButton('确认取消').click()
  await expect(guest.getByText('已取消报名', { exact: true })).toBeVisible()
  await guestButton('我的活动').click()
  await expect(guest.getByRole('button', { name: /周日社区午餐.*曾取消报名/ })).toBeVisible()
  await capture(guest, '10-participant-my-activities')
  expect(expectedErrors).toEqual([])
})
