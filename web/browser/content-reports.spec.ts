import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'

test.use({ trace: 'off' })

const evidence = process.env.ROOMSYNC_EVIDENCE_DIR ?? '../evidence/content-reports'
const postText = 'Queens badminton meetup and practice notes'
const spam = 'Sponsored ticket resale for this practice.'
const harmless = 'Please bring indoor shoes.'
const privateNote = 'Only the reporter and reviewer should see this context.'
const activityTitle = 'Public Queens practice for the report walkthrough'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function signUp(context: BrowserContext, name: string, suffix: string) {
  const response = await context.request.post('/api/accounts', { data: {
    username: 'reports-' + name.toLowerCase() + '-' + suffix, name, password: randomBytes(20).toString('base64url'),
  } })
  expect(response.status()).toBe(201)
}

async function capture(page: Page, label: string) {
  for (const width of [390, 1024, 320]) {
    await page.setViewportSize({ width, height: 870 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.locator('main').evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(width)
    if (width !== 320) await page.screenshot({ path: evidence + '/report-' + label + '-' + width + '.png', fullPage: true })
  }
  await page.setViewportSize({ width: 1024, height: 870 })
}

async function report(item: Locator, kind: 'post' | 'reply', reason: string, note: string) {
  const title = 'Report ' + kind
  await item.getByRole('button', { name: title, exact: true }).click()
  const form = item.getByRole('form', { name: title })
  await form.getByRole('combobox', { name: 'Reason', exact: true }).selectOption(reason)
  await form.getByLabel('Note (optional)').fill(note)
  await form.getByRole('button', { name: 'Submit report', exact: true }).click()
  await expect(item.getByText('Report submitted.', { exact: true })).toBeVisible()
}

async function decide(item: Locator, action: string, reason: string) {
  await item.getByRole('combobox', { name: 'Decision', exact: true }).selectOption(action)
  await item.getByLabel('Decision reason', { exact: true }).fill(reason)
  await item.getByRole('button', { name: 'Record decision', exact: true }).click()
  await expect(item.locator('details').getByText(reason, { exact: true })).toBeVisible()
}

test('reports protect reporters and ordinary readers while moderation preserves linked activities and withdrawals', async ({ browser, baseURL }) => {
  const contexts = await Promise.all([0, 1, 2, 3, 4].map(() => browser.newContext({ baseURL })))
  const [hostContext, reporterContext, authorContext, observerContext, reviewerContext] = contexts
  try {
    const suffix = randomBytes(4).toString('hex')
    await Promise.all([
      signUp(hostContext, 'Casey', suffix), signUp(reporterContext, 'Zhou', suffix),
      signUp(authorContext, 'Riley', suffix), signUp(observerContext, 'Taylor', suffix),
    ])
    expect((await reviewerContext.request.post('/api/session', { data: { account: 'lin', password: 'Lin-local-v1' } })).status()).toBe(200)
    const postResponse = await hostContext.request.post('/api/local-posts', { data: {
      body: postText, county_id: 'us-ny-queens',
    } })
    expect(postResponse.status()).toBe(201)
    const { id: postId } = await postResponse.json() as { id: string }
    const postPath = '/#/posts/' + postId
    const postApi = '/api/local-posts/' + postId
    const published = await hostContext.request.post('/api/activities', { data: {
      key: randomUUID(), source_post_id: postId, title: activityTitle, kind: 'sports', county_id: 'us-ny-queens',
      starts: new Date(Date.now() + 21 * 86_400_000).toISOString(), place: 'Queens Sports Hall, Court 2',
      capacity: 4, note: 'Bring a racket.',
    } })
    expect(published.status()).toBe(201)
    const { id: activityId } = await published.json() as { id: string }
    const activityApi = '/api/activities/' + activityId
    const activityPath = '/#/discover/' + activityId
    const added = await authorContext.request.post(postApi + '/replies', { data: { body: spam } })
    expect(added.status()).toBe(201)
    const { replies: [{ id: replyId }] } = await added.json() as { replies: { id: number }[] }

    const [host, reporter, author, observer, reviewer] = await Promise.all(contexts.map(context => context.newPage()))
    await reporter.goto(postPath)
    await button(reporter, 'View Activity').click()
    await expect(reporter.getByRole('heading', { name: activityTitle })).toBeVisible()
    await expect(reporter).toHaveURL(new URL(activityPath, baseURL).href)
    await button(reporter, 'Join').click()
    await expect(reporter.getByText('Registration confirmed.')).toBeVisible()
    const originalActivity = await (await hostContext.request.get(activityApi)).json()
    expect(originalActivity.active_count).toBe(1)

    await reporter.goto(postPath)
    const reporterReply = reporter.locator('#reply-' + replyId)
    await report(reporterReply, 'reply', 'spam', privateNote)
    await capture(reporter, '01-submitted')
    await reporterReply.getByRole('link', { name: 'View my reports' }).click()
    await expect(reporter.getByText('Submitted', { exact: true })).toBeVisible()
    const retry = { post_id: postId, reply_id: replyId, reason: 'spam', note: privateNote }
    expect((await reporterContext.request.post('/api/reports', { data: retry })).status()).toBe(201)
    expect((await (await reporterContext.request.get('/api/reports')).json()).reports).toHaveLength(1)

    for (const page of [author, observer, host]) {
      await page.goto('/#/reports')
      await expect(page.getByText("You haven't submitted any reports.")).toBeVisible()
      await expect(page.getByText(privateNote, { exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Review queue' })).toHaveCount(0)
      for (const response of [await page.request.get('/api/moderation/reports'),
        await page.request.post('/api/moderation/decisions', { data: { post_id: postId, reply_id: replyId, action: 'hide', reason: 'Denied' } })]) {
        expect(response.status()).toBe(403)
        expect(await response.json()).toEqual({ detail: 'Reviewer access is required.' })
      }
    }
    await observer.goto('/#/reports/queue')
    await expect(observer.getByRole('alert')).toContainText('Reviewer access is required.')
    await capture(observer, '02-review-access-denied')

    await reviewer.goto('/#/reports')
    await reviewer.getByRole('link', { name: 'Review queue' }).click()
    const spamGroup = reviewer.getByRole('article', { name: 'Local reply by Riley' }).filter({ hasText: privateNote })
    await expect(spamGroup.getByText(spam, { exact: true })).toBeVisible()
    await expect(spamGroup.getByText(privateNote, { exact: true })).toBeVisible()
    await capture(reviewer, '03-review-queue')
    await decide(spamGroup, 'hide', 'Unsolicited ticket resale.')
    await reporter.reload()
    await expect(reporter.getByText('Reviewed', { exact: true })).toBeVisible()
    await capture(reporter, '04-private-reviewed-status')
    for (const page of [author, observer]) {
      await page.goto(postPath)
      const row = page.locator('#reply-' + replyId)
      await expect(row.getByText('Reply unavailable')).toBeVisible()
      await expect(page.getByText(spam, { exact: true })).toHaveCount(0)
      await expect(page.getByText(privateNote, { exact: true })).toHaveCount(0)
      const visible = await (await page.request.get(postApi)).json()
      expect(visible.replies[0]).toMatchObject({ hidden: true, body: null })
      expect(JSON.stringify(visible)).not.toContain(privateNote)
    }
    await capture(observer, '05-public-reply-masked')

    await host.goto('/#/inbox')
    const hiddenNotice = host.getByRole('button', { name: /Local post reply.*Reply unavailable/ })
    await expect(hiddenNotice).toBeVisible()
    expect(JSON.stringify(await (await hostContext.request.get('/api/inbox')).json())).not.toContain(spam)
    await expect(host.getByText(privateNote, { exact: true })).toHaveCount(0)
    await capture(host, '06-inbox-reply-masked')
    await hiddenNotice.click()
    await expect(host.locator('#reply-' + replyId)).toBeFocused()
    await expect(host.getByText('Reply unavailable', { exact: true })).toBeVisible()

    expect((await authorContext.request.delete(postApi + '/replies/' + replyId)).status()).toBe(200)
    await reviewer.reload()
    await expect(spamGroup.getByText('Withdrawn by author', { exact: true })).toBeVisible()
    await decide(spamGroup, 'restore', 'Corrected the decision after author withdrawal.')
    await observer.reload()
    await expect(observer.locator('#reply-' + replyId).getByText('Reply withdrawn')).toBeVisible()
    await expect(observer.getByText(spam, { exact: true })).toHaveCount(0)

    await author.reload()
    await author.getByLabel('Your reply').fill(harmless)
    await button(author, 'Post reply').click()
    await expect(author.getByText('Reply posted.')).toBeVisible()
    await reporter.goto(postPath)
    const harmlessItem = reporter.getByRole('listitem').filter({ hasText: harmless })
    await report(harmlessItem, 'reply', 'other', 'Check the warm-up reminder.')
    await reviewer.reload()
    const harmlessGroup = reviewer.getByRole('article', { name: 'Local reply by Riley' }).filter({ hasText: harmless })
    await decide(harmlessGroup, 'dismiss', 'Ordinary practice reminder.')
    await observer.reload()
    await expect(observer.getByText(harmless, { exact: true })).toBeVisible()

    const postItem = reporter.locator('article.rs-local-post')
    await report(postItem, 'post', 'other', 'Verify the linked event stays available.')
    await reviewer.reload()
    const postGroup = reviewer.getByRole('article', { name: 'Local post by Casey', exact: true })
    await decide(postGroup, 'hide', 'Temporarily hiding the discussion prompt.')
    await observer.reload()
    await expect(observer.getByText('Post unavailable', { exact: true })).toBeVisible()
    await expect(observer.getByText(postText, { exact: true })).toHaveCount(0)
    const publicFeed = await (await observerContext.request.get('/api/local-posts?county_id=us-ny-queens')).json() as { id: string; body: string | null; activity_id: string }[]
    expect(publicFeed.find(item => item.id === postId)).toMatchObject({ body: null, activity_id: activityId })
    await capture(observer, '07-hidden-post-with-activity')
    await button(observer, 'View Activity').click()
    await expect(observer).toHaveURL(new URL(activityPath, baseURL).href)
    await expect(button(observer, 'Join')).toBeEnabled()
    expect(await (await hostContext.request.get(activityApi)).json()).toEqual(originalActivity)

    await decide(postGroup, 'restore', 'The discussion prompt can be visible again.')
    await observer.goto(postPath)
    await expect(observer.getByText(postText, { exact: true })).toBeVisible()
    await button(observer, 'View Activity').click()
    await expect(observer).toHaveURL(new URL(activityPath, baseURL).href)
    await button(observer, 'Join').click()
    await expect(observer.getByText('Registration confirmed.')).toBeVisible()
    expect((await (await reporterContext.request.get(activityApi)).json()).registration).toBe('joined')
    expect((await (await observerContext.request.get(activityApi)).json()).active_count).toBe(2)
    await capture(observer, '08-original-activity-preserved')
    await capture(reviewer, '09-decision-history')
  } finally {
    await Promise.all(contexts.map(context => context.close()))
  }
})
