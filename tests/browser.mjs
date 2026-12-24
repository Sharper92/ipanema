// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const postgres = process.env.IPANEMA_PG_TEST === '1'
const artifact = postgres ? 'release/index.cjs' : 'dist/server/index.js'
const launcher = postgres ? 'tests/pg-server.mjs' : 'scripts/serve.mjs'
const hash = createHash('sha256')
  .update(await readFile(artifact))
  .digest('hex')
console.log(artifact, 'SHA-256', hash)
const root = await mkdtemp(join(tmpdir(), 'ipanema-e2e-'))
const server = spawn(process.execPath, [launcher, '--port', '0', '--data', root], {
  stdio: ['ignore', 'pipe', 'inherit'],
})
let browser
const problems = [],
  expected = [],
  negative = []
const folder = process.env.QA_SHOTS
async function snap(page, name) {
  await page.evaluate(() => document.fonts.ready)
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    name + ' overflow',
  )
  if (!folder) return
  await mkdir(folder, { recursive: true })
  await page.screenshot({ path: join(folder, name + '.png'), fullPage: true })
}
try {
  const origin = await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error('Server timeout')), 18000)
    server.once('exit', () => {
      clearTimeout(timer)
      fail(Error('Server exited during startup'))
    })
    server.stdout.on('data', (data) => {
      const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+/)
      if (url) {
        clearTimeout(timer)
        ok(url[0])
      }
    })
  })
  browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: true })
  async function tab(width = 1280) {
    const c = await browser.newContext({
      viewport: { width, height: 900 },
      locale: 'ru-RU',
      timezoneId: 'Asia/Yekaterinburg',
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    c.setDefaultTimeout(7500)
    c.on('request', (r) => {
      if (!r.url().startsWith(origin + '/')) problems.push('external ' + r.url())
    })
    c.on('requestfailed', (r) => problems.push([r.url(), r.failure()?.errorText]))
    c.on('response', (r) => {
      if (r.status() < 400) return
      const label = new URL(r.url()).pathname + ' ' + r.status()
      const i = expected.indexOf(label)
      if (i < 0) problems.push(label)
      else {
        expected.splice(i, 1)
        negative.push(label)
      }
    })
    c.on('page', (p) => {
      p.on('pageerror', (e) => problems.push(e.message))
      p.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('Failed to load resource')) problems.push(m.text())
      })
    })
    return c.newPage()
  }
  const to = async (p, path, el) => {
    await p.goto(origin + path)
    await p.waitForSelector(el)
  }
  const phone = (n) => '+790000000' + n
  const fill = (p, k, v) => p.fill('[name="' + k + '"]', v)
  async function person(p, n, code = '0000') {
    await fill(p, 'first', 'Анна')
    await fill(p, 'last', 'Тестова')
    await fill(p, 'phone', phone(n))
    await fill(p, 'code', code)
  }
  async function login(p, route, n, sel) {
    await to(p, route, '#auth')
    await fill(p, 'phone', phone(n))
    await fill(p, 'code', '0000')
    await p.click('#auth button[type=submit]')
    await p.waitForSelector(sel)
  }
  async function reserve(p, title, n, wrong = false) {
    await p.locator('.slot').filter({ hasText: title }).first().locator('.book').click()
    await person(p, n, wrong ? '0001' : '0000')
    if (wrong) {
      expected.push('/api/book 400')
      await p.click('#reserve button')
      await p.waitForSelector('#reserve .error:not(:empty)')
      assert.equal(await p.inputValue('[name=phone]'), phone(n))
      await fill(p, 'code', '0000')
    }
  }
  const submitBooking = async (p) => {
    await p.click('#reserve button')
    await p.waitForSelector('dialog a[href="/my"]')
  }
  const admin = await tab(),
    guest = await tab(390),
    second = await tab(768),
    third = await tab(1280)
  await to(guest, '/', '.slot')
  await snap(guest, 'mobile')
  await guest.click('.next')
  await guest.click('.prev')
  await guest.click('.today')
  await guest.selectOption('#teacher', 'anna')
  await guest.selectOption('#type', 'solo')
  await guest.selectOption('#dance', 'Бачата')
  assert.equal(await guest.locator('.slot').count(), 1)
  assert.match(await guest.innerText('.slot'), /Индивидуально/)
  await to(admin, '/', '.slot')
  await snap(admin, 'desktop')
  const nonces = await Promise.all(
    ['/', '/studio'].map(async (path) => {
      const r = await admin.request.get(origin + path)
      const csp = r.headers()['content-security-policy']
      assert(!csp.includes('unsafe-inline'))
      const nonce = csp.match(/'nonce-([A-Za-z0-9+/]+)'/)[1]
      assert((await r.text()).includes('nonce="' + nonce + '"'))
      return nonce
    }),
  )
  assert.notEqual(nonces[0], nonces[1])
  assert(
    await admin.evaluate(() =>
      [...document.querySelectorAll('svg.icon use')].every((el) => el.getBBox().width > 0),
    ),
    'Missing icon in calendar',
  )
  await admin.click('.studio-link')
  await admin.click('#up')
  await person(admin, 21)
  await fill(admin, 'business', 'Ритм & Co')
  await admin.click('#auth [type=submit]')
  await admin.waitForSelector('#add')
  assert.equal(await admin.locator('#copy').count(), 0)
  async function add(title, time, group) {
    await admin.click('#add')
    await fill(admin, 'title', title)
    await admin.click('#all')
    await fill(admin, 'time', time)
    if (group) await fill(admin, 'capacity', String(group))
    else await admin.selectOption('[name=mode]', 'solo')
    await admin.click('#edit [type=submit]')
  }
  await add('Самба', '18:00', 2)
  await admin.waitForSelector('.rule')
  await add('Соло', '18:30', 0)
  await admin.waitForSelector('#edit .error:not(:empty)')
  await fill(admin, 'time', '19:00')
  await admin.click('#edit [type=submit]')
  await admin.waitForSelector('dialog', { state: 'hidden' })
  await admin.reload()
  await admin.waitForSelector('.tag.draft')
  assert.equal(await admin.locator('.rule').count(), 2)
  await admin.click('#publish [type=submit]')
  await admin.waitForSelector('#copy')
  await admin.click('#copy')
  const url = await admin.inputValue('#link input')
  assert.equal(await admin.evaluate(() => navigator.clipboard.readText()), url)
  const path = new URL(url).pathname
  assert.match(path, /^\/c\/[a-z0-9]+$/)
  await snap(admin, 'published')
  const other = await admin.context().newPage()
  await to(other, '/studio', '.rule')
  await other.locator('[data-edit]').first().click()
  await fill(other, 'capacity', '3')
  await other.click('#edit [type=submit]')
  await admin.locator('[data-edit]').last().click()
  await fill(admin, 'title', 'Соло 2')
  await admin.click('#edit [type=submit]')
  await admin.click('#publish [type=submit]')
  await admin.waitForSelector('#publish .active')
  assert.equal(await admin.inputValue('#link input'), url)
  expected.push('/api/schedule 409')
  await other.click('#publish [type=submit]')
  await other.waitForSelector('#publish .error:not(:empty)')
  await other.reload()
  await other.click('.stale summary')
  await other.click('#keep')
  await other.waitForSelector('.tag.draft')
  assert.match(await other.innerText('.rows'), /до 3 чел/)
  await other.click('#reset')
  await other.click('#discard')
  await other.waitForSelector('#publish .active')
  assert.match(await other.innerText('.rows'), /Соло 2/)
  await other.close()
  console.log('Concurrent editors, stale draft recovery and stable calendar URL OK')
  const popupPromise = admin.waitForEvent('popup')
  await admin.click('#link a')
  const popup = await popupPromise
  await popup.waitForSelector('.slot')
  assert.equal(popup.url(), url)
  await popup.close()
  console.log('Registration, draft, overlap prevention, publishing, clipboard, new tab OK')
  for (const p of [guest, second, third]) {
    await to(p, path, '.day')
    await p.locator('.day').nth(1).click()
    assert.equal(await p.locator('.slot').count(), 2)
  }
  await reserve(guest, 'Самба', 11, true)
  await snap(guest, 'reserve')
  await submitBooking(guest)
  await guest.click('dialog a[href="/my"]')
  await guest.waitForSelector('.cancel')
  await guest.reload()
  await guest.waitForSelector('.cancel')
  await Promise.all([reserve(second, 'Самба', 12), reserve(third, 'Самба', 13)])
  expected.push('/api/book 409')
  await Promise.all(
    [second, third].map(async (p) => {
      await p.click('#reserve button')
      await p.waitForSelector('dialog a[href="/my"],#reserve .error:not(:empty)')
    }),
  )
  const loser = (await second.locator('dialog a[href="/my"]').count()) ? third : second
  assert.match(await loser.innerText('#reserve .error'), /заняты/)
  await loser.click('[data-close]')
  await loser.waitForSelector('.full')
  assert.equal(await loser.locator('.full').count(), 1)
  await admin.click('.tabs a[href="#clients"]')
  await admin.waitForSelector('.record')
  assert.equal(await admin.locator('.record').count(), 2)
  await snap(admin, 'roster')
  await admin.click('.tabs a[href="#hooks"]')
  await admin.waitForSelector('details .active')
  await admin.click('.tabs a[href="#clients"]')
  await admin.click('.tabs a[href="#hooks"]')
  await admin.waitForSelector('details .active')
  await admin.click('details:first-child summary')
  const event = JSON.parse(await admin.innerText('details[open] pre'))
  assert.equal(event.title, 'Самба')
  assert.equal(event.durationMinutes, 60)
  await snap(admin, 'hook')
  await admin.click('.tabs a[href="#plan"]')
  await admin.waitForSelector('.rule')
  await admin.locator('[data-delete]').first().click()
  await admin.click('#remove')
  expected.push('/api/schedule 409')
  await admin.click('#publish [type=submit]')
  await admin.waitForSelector('#publish .error:not(:empty)')
  await admin.click('#reset')
  await admin.click('#discard')
  await admin.waitForSelector('.rule')
  assert.equal(await admin.locator('.rule').count(), 2)
  console.log('Last group place race, conflict, roster, webhook, edit protection OK')
  await to(guest, '/c/dmitry', '.day')
  await guest.locator('.day').nth(1).click()
  await guest.locator('.slot').filter({ hasText: 'Кизомба' }).locator('.book').click()
  assert.equal(await guest.inputValue('[name=phone]'), phone(11))
  await fill(guest, 'code', '0000')
  await submitBooking(guest)
  await guest.click('dialog a[href="/my"]')
  await guest.waitForSelector('.cancel')
  assert.equal(await guest.locator('.cancel').count(), 2)
  await snap(guest, 'my')
  await guest.click('#logout')
  await guest.waitForSelector('#auth')
  await login(guest, '/my', 11, '.cancel')
  assert.equal(await guest.locator('.cancel').count(), 2)
  await guest.locator('.personal-row').filter({ hasText: 'Самба' }).locator('.cancel').click()
  await guest.click('#cancel [type=submit]')
  await guest.waitForSelector('.tag.cancelled')
  await guest.reload()
  await guest.waitForSelector('.tag.cancelled')
  assert.equal(await guest.locator('.cancel').count(), 1)
  await loser.reload()
  await loser.locator('.day').nth(1).click()
  assert.match(await loser.innerText('.slot:first-child'), /1 место из 2/)
  await reserve(loser, 'Самба', 14)
  await submitBooking(loser)
  await to(guest, path, '.day')
  await guest.locator('.day').nth(1).click()
  await reserve(guest, 'Соло', 11)
  await submitBooking(guest)
  await to(loser, path, '.day')
  await loser.locator('.day').nth(1).click()
  assert.equal(await loser.locator('.full').count(), 1)
  await admin.click('#logout')
  await admin.waitForSelector('#auth')
  await login(admin, '/studio', 21, '.rule')
  assert.equal(await admin.inputValue('#link input'), url)
  await admin.click('#logout')
  await admin.waitForSelector('#demo')
  await admin.click('#demo')
  await admin.click('#auth [type=submit]')
  await admin.waitForSelector('.rule')
  await admin.click('.tabs a[href="#clients"]')
  await admin.waitForSelector('#logs .blank')
  await admin.click('#logout')
  await admin.waitForSelector('#auth')
  console.log('Multiple teachers, reauthentication, cancellation, rebooking, individual limit and scope OK')
  for (const width of [320, 375, 430, 700, 780, 920, 1024, 1440]) {
    await admin.setViewportSize({ width, height: 820 })
    await to(admin, '/', '.slot')
    await snap(admin, 'calendar-' + width)
    await to(admin, '/studio', '#auth')
    await admin.click('#up')
    await snap(admin, 'register-' + width)
  }
  console.log('Negative cases (expected HTTP statuses)', negative)
  assert.deepEqual(expected, [])
  assert.deepEqual(problems, [])
  console.log('Browser and network checks passed')
} catch (e) {
  for (const [i, c] of (browser?.contexts() || []).entries()) {
    for (const p of c.pages()) {
      console.log(
        i,
        p.url(),
        (
          await p
            .locator('body')
            .innerText({ timeout: 2000 })
            .catch(() => '')
        ).slice(-600),
      )
      if (folder) await snap(p, 'error-' + i).catch(() => {})
    }
  }
  console.log('Issues', problems)
  throw e
} finally {
  await browser?.close()
  if (server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit')
    server.kill()
    await exit
  }
  await rm(root, { recursive: true, force: true })
}
