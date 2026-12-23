import { checkGraph } from './check-graph.mjs'
import { unzipSync } from 'fflate'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export async function verifyDiscovery(url, password, host) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: process.env.FLOWKERNEL_BROWSER || 'chrome' })
  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.fill('[name=username]', 'admin')
    await page.fill('[name=password]', password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText('Last 100 runs · UTC').waitFor({ timeout: 5000 })
    await page.getByRole('button', { name: 'Builds', exact: true, pressed: true }).waitFor()
    await page.getByLabel('Repository', { exact: true }).waitFor()
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Operations').click()
    await page
      .locator('.workerRow')
      .filter({ hasText: 'alpha' })
      .getByText(/MiB heap/)
      .waitFor({ timeout: 10000 })
    await button('Drain alpha').click()
    await button('Resume alpha').waitFor({ timeout: 5000 })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await button('Resume alpha').click()
    await button('Drain alpha').waitFor({ timeout: 5000 })
    await page.setViewportSize({ width: 1440, height: 920 })
    console.log('Verified worker stats, drain, resume and mobile maintenance controls.')
    await checkDiscovery(page, 'https://' + host + '/public.git')
    await checkGraph(page)
    await page.route('**/api/builds/sources', (route) => route.fulfill({ json: [] }))
    await page.reload()
    await page
      .getByRole('button', { name: 'Run history', exact: true, pressed: true })
      .waitFor({ timeout: 6000 })
    await page.getByRole('button', { name: 'Builds', exact: true }).click()
    await page.getByText(/No repositories available/).waitFor()
    console.log('Verified Builds landing, empty project fallback and manual navigation.')
  } finally {
    await browser.close()
  }
}

export async function checkDiscovery(page, origin) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Administration').click()
  await button('Add repository').click()
  const form = page.locator('.repoAdmin form').first()
  await form.locator('[name=origin]').fill(origin)
  const response = page.waitForResponse((r) => r.url().endsWith('/api/admin/sources/analyze'))
  await button('Analyze repository').click()
  const result = await response
  assert.equal(result.status(), 200)
  const report = await result.json()
  const web = report.drafts.findIndex((d) => d.module === 'web')
  assert.ok(web >= 0)
  await page.getByText(/Existing workflows kept/).waitFor()
  await form.locator('.discovery select').selectOption(String(web))
  const draft = report.drafts[web]
  const preview = form.locator('.scanPreview pre')
  assert.equal((await preview.textContent()).trim(), draft.yaml.trim())
  await page.setViewportSize({ width: 390, height: 840 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const download = page.waitForEvent('download')
  await button('Download ZIP & fill settings').click()
  const file = await download
  assert.equal(file.suggestedFilename(), 'flowkernel-workflow.zip')
  const files = unzipSync(await readFile(await file.path()))
  assert.deepEqual(Object.keys(files), ['web/.flowkernel.yml'])
  assert.equal(Buffer.from(files['web/.flowkernel.yml']).toString(), draft.yaml)
  assert.equal(await form.locator('[name=image]').inputValue(), draft.image)
  assert.equal(await form.locator('[name=module]').inputValue(), 'web')
  await form.locator('[name=branch]').fill('release')
  assert.equal(await preview.count(), 0)
  console.log('Verified discovery, mobile layout, YAML download and stale preview removal.')
}

export async function verifyOnboarding(url, password, host) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: process.env.FLOWKERNEL_BROWSER || 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto(url)
    await page.fill('[name=username]', 'admin')
    await page.fill('[name=password]', password)
    await button('Sign in').click()
    await button('Quick start').click()
    await button('Connect repository').click()
    const form = page.locator('.repoAdmin form')
    await form.locator('[name=id]').fill('welcome')
    await form.locator('[name=origin]').fill('https://' + host + '/public.git')
    await form.locator('[name=module]').fill('web')
    await form.locator('[name=image]').fill('node:22-bookworm-slim')
    await button('Verify and register').click()
    const picker = page.getByRole('combobox', { name: 'Repository', exact: true })
    await picker.waitFor()
    assert.equal(await picker.inputValue(), 'welcome')
    await button('Check setup').click()
    await page.getByText(/Commit .flowkernel.yml in the build directory/).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    console.log('Verified registration, selected project and missing workflow guidance on mobile.')
  } finally {
    await browser.close()
  }
}
