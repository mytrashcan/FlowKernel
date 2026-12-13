import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { unzipSync } from 'fflate'

export async function checkStarters(page) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Browse examples').click()
  for (const [id, label] of Object.entries({
    c: 'C17',
    cpp: 'C++20',
    java: 'Java',
    node: 'Node.js',
    python: 'Python',
    dag: 'Parallel checks',
  })) {
    await button(label).click()
    const dir = new URL('../examples/ci/' + id + '/', import.meta.url)
    const workflow = await readFile(new URL('.flowkernel.yml', dir), 'utf8')
    assert.equal(await page.locator('.starterCode pre').textContent(), workflow)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const pending = page.waitForEvent('download')
    await button('Download ZIP').click()
    const download = await pending
    assert.equal(download.suggestedFilename(), 'flowkernel-' + id + '.zip')
    const files = unzipSync(await readFile(await download.path()))
    assert.deepEqual(Object.keys(files).sort(), (await readdir(dir)).sort())
    for (const [name, bytes] of Object.entries(files))
      assert.deepEqual(Buffer.from(bytes), await readFile(new URL(name, dir)))
  }
  await button('Back to guide').click()
  console.log('Verified all six starter archives and workflow previews.')
}
