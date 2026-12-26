import assert from 'node:assert/strict'

export async function checkGraph(page) {
  await page.setViewportSize({ width: 1440, height: 920 })
  const row = {
    source_id: 'flowkernel',
    run_id: 101,
    revision: 'd'.repeat(40),
    status: 'FAILED',
    created_at: new Date().toISOString(),
    image: 'python:3.13-slim',
    branch: 'main',
    module_dir: '.',
    log_expired_at: 'expired',
    worker_name: 'alpha',
    output: 'Workflow failed',
  }
  const step = (id, name, needs, status, elapsedMs) => ({ id, name, needs, status, elapsedMs })
  const steps = [
    step('package', 'Package results', ['test', 'style'], 'SKIPPED', 0),
    step('init', 'Prepare', [], 'SUCCEEDED', 211),
    step('test', 'Test arithmetic', ['init'], 'FAILED', 1250),
    step('style', 'Test formatting', ['init'], 'SUCCEEDED', 830),
  ]
  await page.route('**/api/builds**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/builds/sources')
      return route.fulfill({
        json: [
          {
            id: 'flowkernel',
            branch: 'main',
            module: '.',
            image: row.image,
            targets: [{ name: 'offline', platform: 'linux/arm64' }],
            writable: true,
          },
        ],
      })
    if (path === '/api/builds/source') return route.fulfill({ json: { revision: row.revision } })
    if (path === '/api/builds')
      return route.fulfill({
        json: [
          row,
          ...['miss', 'hit'].map((kind, i) => ({
            ...row,
            run_id: 100 - i,
            elapsed_ms: i ? 1000 : 2000,
            status: 'SUCCEEDED',
            output: 'Docker workflow passed · cache ' + kind,
          })),
        ],
      })
    if (path.endsWith('/steps')) return route.fulfill({ json: steps })
    return route.continue()
  })
  await page.getByRole('button', { name: 'Builds', exact: true }).click()
  await page.getByLabel('Worker', { exact: true }).selectOption('linux/arm64')
  assert.ok((await page.locator('.poolSummary').innerText()).includes('0 / 1 online'))
  await page.getByText('Builds will wait for an authorized worker to connect.').waitFor()
  await page.locator('.stepNode.FAILED').waitFor({ timeout: 6000 })
  assert.equal(await page.locator('.stepNode').count(), 4)
  assert.equal(await page.locator('.stepCanvas > svg > path').count(), 4)
  assert.match(await page.locator('.cacheSummary').innerText(), /50%/)
  await page.locator('.cacheHistory summary').click()
  const history = await page.locator('.cacheHistory').innerText()
  assert.match(history, /alpha/)
  assert.match(history, /1\/2 hits/)
  assert.match(history, /#100 .* Miss/)
  await page.locator('.dependencyGuide summary').click()
  const inspect = await page.locator('.dependencyCommand').innerText()
  assert.match(inspect, /^worker doctor deps /)
  assert.ok(inspect.includes("--project='flowkernel'"))
  assert.ok(inspect.includes("--image='python:3.13-slim'"))
  assert.ok(!inspect.includes('--download'))
  await page.locator('.stepNode.SKIPPED').click()
  assert.match(await page.locator('.stepInspector').innerText(), /Needs · test, style/)
  assert.equal(await page.locator('.stepCanvas .emphasis').count(), 2)
  if (process.env.FLOWKERNEL_GRAPH_PREVIEW)
    await page.locator('.workflowSteps').screenshot({ path: process.env.FLOWKERNEL_GRAPH_PREVIEW })
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByRole('button', { name: 'List', exact: true }).click()
  assert.equal(await page.locator('.stepNeeds a').count(), 4)
  await page.getByRole('button', { name: 'Graph', exact: true }).click()
  assert.equal(await page.locator('.stepNode').count(), 4)
  console.log(
    'Verified workflow graph, failed and skipped nodes, mobile layout, list view and cache summary.',
  )
}

export async function verifyDockerGraph(url, password) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: process.env.FLOWKERNEL_BROWSER || 'chrome' })
  try {
    const page = await browser.newPage()
    await page.goto(url)
    await page.fill('[name=username]', 'admin')
    await page.fill('[name=password]', password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('button', { name: 'Builds', exact: true }).click()
    await page.getByLabel('Repository', { exact: true }).selectOption('dag')
    await page.locator('.stepNode.SUCCEEDED').first().waitFor({ timeout: 8000 })
    assert.equal(await page.locator('.stepNode.SUCCEEDED').count(), 4)
    await page.locator('.stepNode').filter({ hasText: 'Package results' }).click()
    assert.match(await page.locator('.stepInspector').innerText(), /Needs · unit, format/)
    console.log('Verified the workflow graph against a completed Docker build.')
  } finally {
    await browser.close()
  }
}
