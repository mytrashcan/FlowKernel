// Run only against a fresh quick-start project. This submits one real build.
import { checkStarters } from './check-starters.mjs'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const url = 'http://127.0.0.1:' + (process.env.FLOWKERNEL_PORT || '8787')
const password = execFileSync('sh', ['quickstart.sh', 'password'], { encoding: 'utf8' }).trim()
const browser = await chromium.launch({ channel: process.env.FLOWKERNEL_BROWSER || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 660 } })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.goto(url)
  await page.fill('[name=username]', 'admin')
  await page.fill('[name=password]', password)
  await button('Sign in').click()
  await page.getByText('2 local workers online').waitFor()
  await button('Skip setup').click()
  await button('Quick start').click()
  await button('Review source').click()
  await page.getByText('Review the commit').waitFor()
  await page.setViewportSize({ width: 390, height: 820 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390))
  await button('Back').click()
  await checkStarters(page)
  await button('Review source').click()
  await button('Run demo build').click()
  await button('Verify artifact').waitFor({ timeout: 195000 })
  await button('Verify artifact').click()
  await page.getByText('Artifact verified').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390))
  await button('Browse examples').click()
  await button('Back to guide').click()
  await page.getByText('Artifact verified').waitFor()
  await button('Open Builds').click()
  await page.locator('.download').waitFor()
  await page.reload()
  await page.getByText('Job dashboard').waitFor()
  console.log('Verified first-run guide, review, mobile layout, artifact checksum and reload.')
} finally {
  await browser.close()
}
