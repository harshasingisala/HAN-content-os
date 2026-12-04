import { expect, test } from '@playwright/test'
import { localEnvironment, provisionFixture, provisionUser, samplePng } from '../../scripts/local-fixtures.mjs'

test('administrator plans, uploads, assigns, reviews and revises persisted content', async ({ page }) => {
  const env = localEnvironment()
  let fixture
  try { fixture = await provisionFixture(env) } finally { await env.sql.end() }
  const openPage = name => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click()
  await page.goto('/')
  await page.getByLabel('Email address').fill(fixture.owner.email)
  await page.getByLabel('Password').fill(fixture.owner.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Command Center' })).toBeVisible()
  await openPage('Workspaces')
  await page.getByLabel('Workspace name').fill('Browser client')
  await page.getByLabel('Client timezone').fill('Asia/Kolkata')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page.getByRole('button', { name: 'Browser client' })).toBeVisible()
  await openPage('Settings')
  await page.getByLabel('Team member name').fill('Browser designer')
  await page.getByRole('button', { name: 'Add team member' }).click()
  await expect(page.getByText('Browser designer', { exact: true })).toBeVisible()
  await openPage('Content')
  await page.getByLabel('Campaign name', { exact: true }).fill('Browser campaign')
  await page.getByRole('button', { name: 'Create campaign' }).click()
  await expect(page.getByLabel('Content campaign')).toContainText('Browser campaign')
  await page.getByLabel('Content campaign').selectOption({ label: 'Browser campaign' })
  await page.getByLabel('Content title').fill('Launch creative')
  await page.getByLabel('Brief').fill('Synthetic browser workflow')
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date())
  const year = month.find(part => part.type === 'year').value
  const number = month.find(part => part.type === 'month').value
  await page.getByLabel('Calendar date and time').fill(year + '-' + number + '-01T00:15')
  await page.getByRole('button', { name: 'Create content' }).click()
  await expect(page.getByRole('heading', { name: 'Launch creative' })).toBeVisible()
  await page.getByLabel('Media file').setInputFiles({ name: 'browser.png', mimeType: 'image/png', buffer: samplePng })
  await page.getByRole('button', { name: 'Upload asset' }).click()
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible()
  if (process.env.HAN_TEST_STACK === 'mega_phase2') {
    const video = Buffer.alloc(21 * 1024 * 1024)
    Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]).copy(video)
    const chunkUploaded = page.waitForResponse(response =>
      response.url().includes('/upload/resumable/') && response.request().method() === 'PATCH' && response.status() === 204)
    await page.getByLabel('Media file').setInputFiles({ name: 'synthetic-video.mp4', mimeType: 'video/mp4', buffer: video })
    await page.getByRole('button', { name: 'Upload asset' }).click()
    await chunkUploaded
    await expect(page.getByText('synthetic-video.mp4', { exact: true })).toBeVisible()
  }
  await page.getByLabel('Task title').fill('Design first draft')
  await page.getByLabel('Assignee').selectOption({ label: 'Browser designer' })
  await page.getByRole('button', { name: 'Assign task' }).click()
  await expect(page.getByText('Design first draft', { exact: true })).toBeVisible()

  async function progress() {
    for (const name of ['Plan content', 'Start production', 'Submit for review']) {
      await page.getByRole('button', { name, exact: true }).click()
    }
  }
  await progress()
  await openPage('Approvals')
  await page.getByRole('button', { name: 'Launch creative', exact: true }).click()
  await page.getByLabel('Revision note').fill('Revise the headline')
  await page.getByRole('button', { name: 'Request revision', exact: true }).click()
  await expect(page.getByText('Revise the headline', { exact: true })).toBeVisible()
  await page.getByLabel('Content title').fill('Launch creative v2')
  await page.getByRole('button', { name: 'Save content changes' }).click()
  await expect(page.getByRole('heading', { name: 'Launch creative v2' })).toBeVisible()
  await progress()
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(page.getByText('Revision 2 · Approved', { exact: true })).toBeVisible()
  if (process.env.HAN_TEST_STACK === 'mega_phase2') {
    await openPage('Publishing')
    await page.getByRole('combobox', { name: 'Platform', exact: true }).selectOption('linkedin')
    await page.getByLabel('Account name').fill('Browser company page')
    await page.getByRole('button', { name: 'Add manual account' }).click()
    await page.getByLabel('Caption', { exact: true }).fill('Synthetic manual publishing caption')
    await page.getByRole('button', { name: 'Save new variant version' }).click()
    await page.getByRole('button', { name: 'Approve variant' }).click()
    await page.getByRole('button', { name: 'Schedule manual publication' }).click()
    await page.getByLabel('Post URL').fill('https://www.linkedin.com/feed/update/synthetic-browser')
    await page.getByRole('button', { name: 'Confirm manual publication' }).click()
    await expect(page.getByText('Manually confirmed', { exact: true })).toBeVisible()
  }
  await openPage('Calendar')
  const entry = page.getByRole('button', { name: /Launch creative v2/ })
  await expect(entry).toBeVisible()
  await expect(entry.locator('..').locator('time')).toHaveAttribute('datetime', year + '-' + number + '-01')
  await page.reload()
  await page.getByRole('button', { name: 'Launch creative v2', exact: true }).click()
  await expect(page.getByText('Design first draft', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Download' }).first()).toBeVisible()
  await page.getByLabel('Brief').fill('Amend approved text')
  await page.getByRole('button', { name: 'Save content changes' }).click()
  await expect(page.getByText('Draft', { exact: true })).toBeVisible()
  await openPage('Calendar')
  await expect(page.getByText('No approved content this month.')).toBeVisible()
  await openPage('Activity')
  await expect(page.getByText('content · approved · revision 2', { exact: true })).toBeVisible()
})

test('a valid Auth user without a membership cannot access the workspace on mobile', async ({ page }) => {
  const env = localEnvironment()
  let actor
  try { actor = await provisionUser(env.admin, 'no-membership') } finally { await env.sql.end() }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByLabel('Email address').fill(actor.email)
  await page.getByLabel('Password').fill(actor.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Administrator access required' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
})
