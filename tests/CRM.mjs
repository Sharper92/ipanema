// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// Inject faults only into a fresh, isolated D1 or local test PostgreSQL.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const postgres = process.env.IPANEMA_PG_TEST === '1'
const scriptPath = postgres ? 'release/index.cjs' : 'dist/server/index.js'
const digest = createHash('sha256')
  .update(await readFile(scriptPath))
  .digest('hex')
console.log(scriptPath, 'SHA-256', digest)

async function d1Fixture() {
  const { Miniflare } = await import('miniflare')
  const mf = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    modules: true,
    scriptPath,
    compatibilityDate: '2026-03-01',
    d1Databases: { DB: 'crm-fault-injection' },
    d1Persist: false,
  })
  try {
    const db = await mf.getD1Database('DB')
    const dir = 'dist/.openai/drizzle'
    const files = (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()
    const sql = (await Promise.all(files.map((n) => readFile(dir + '/' + n, 'utf8'))))
      .flatMap((s) => s.split('--> statement-breakpoint'))
      .map((s) => s.trim())
      .filter(Boolean)
    await db.batch(sql.map((s) => db.prepare(s)))
    return {
      origin: 'https://studio.test',
      dispatch: (url, request) => mf.dispatchFetch(url, request),
      run: (text) => db.prepare(text).run(),
      row: (text, ...params) =>
        db
          .prepare(text)
          .bind(...params)
          .first(),
      dispose: () => mf.dispose(),
    }
  } catch (e) {
    await mf.dispose()
    throw e
  }
}

async function pgFixture() {
  const { launch } = await import('./pg-server.mjs')
  const { Client } = await import('pg')
  const server = await launch()
  const db = new Client({ connectionString: server.database })
  try {
    await db.connect()
  } catch (e) {
    await server.stop()
    throw e
  }
  return {
    origin: server.origin,
    dispatch: (url, request) =>
      fetch(url, { ...request, redirect: 'error', signal: AbortSignal.timeout(15000) }),
    run: (text) => db.query(text),
    row: async (text, ...params) => (await db.query(text, params)).rows[0],
    dispose: async () => {
      await Promise.all([db.end(), server.stop()])
    },
  }
}

const { origin, dispatch, run, row, dispose } = await (postgres ? pgFixture() : d1Fixture())
const cookies = new Map()
async function call(path, data, status = 200) {
  const request = {
    method: data ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      Cookie: [...cookies.values()].join('; '),
    },
    body: data && JSON.stringify(data),
  }
  const res = await dispatch(origin + '/api/' + path, request)
  if (status >= 400) assert.equal(res.headers.get('set-cookie'), null)
  const result = await res.json()
  assert.equal(res.status, status, path + ' ' + JSON.stringify(result).slice(0, 200))
  const cookie = res.headers.get('Set-Cookie')
  if (cookie) {
    assert.equal(/;\s*Secure(?:;|$)/i.test(cookie), origin.startsWith('https:'))
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Lax/)
    cookies.set(cookie.split('=')[0], cookie.split(';')[0])
  }
  return result
}

async function waitForEvent(id, attempts, delivered) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const { events } = await call('dashboard')
    const event = events.find((e) => e.bookingId === id)
    if (event?.attempts === attempts && event.delivered === delivered) return event
    await delay(100)
  }
  assert.fail('Webhook recovery timed out')
}

try {
  const count = async (table, n) => {
    const record = await row('SELECT count(*) AS n FROM ' + table)
    assert.equal(Number(record.n), n, table)
  }

  const state = await call('state')
  const calendar = await call('calendar/anna')
  assert.equal(state.studios.length, 2)
  await count('admins', 0)
  await call('login', { role: 'admin', phone: '+79000000001', code: '0000' })
  const profile = (await call('state')).admin
  const [first, second] = calendar.slots.filter((s) => s.date !== state.today)
  const input = (s) => ({
    slug: 'anna',
    date: s.date,
    time: s.time,
    title: s.title,
    capacity: s.capacity,
    first: 'Елена',
    last: 'Лебедева',
    phone: '+79000001001',
    code: '0000',
  })
  const one = await call('book', input(first))
  const delivered = await waitForEvent(one.id, 1, true)
  const receipt = await row('SELECT * FROM inbox')
  assert.deepEqual(JSON.parse(receipt.payload), delivered.payload)
  assert.equal(receipt.event_key, delivered.payload.eventId)

  const edit = {
    slug: 'anna',
    version: profile.version,
    rules: profile.rules.filter((r) => r.time !== first.time),
  }
  await call('schedule', edit, 409)
  await call('schedule', { ...edit, rules: profile.rules })
  await count('admins', 1)
  await call('schedule', edit, 409)
  console.log('Virtual calendar, cookie flags and occupied schedule protection OK')

  // The receiver committed, but the sender missed the acknowledgement.
  await run('UPDATE outbox SET delivered=0,next_attempt=0')
  const retry = await waitForEvent(one.id, 2, true)
  assert.deepEqual(retry.payload, delivered.payload)
  await count('inbox', 1)
  assert.deepEqual(await row('SELECT * FROM inbox'), receipt)
  console.log('Lost response retried with the same key and one unchanged CRM record')

  // Fault injection only in the ephemeral test database. A temporary unique
  // index rejects the second insert. Verify the entire transaction rolls back.
  await run('CREATE UNIQUE INDEX simulate_full_queue ON outbox ((1))')
  await call('book', input(second), 500)
  await count('bookings', 1)
  await count('outbox', 1)
  assert.equal((await call('bookings')).bookings[0].id, one.id)
  await run('DROP INDEX simulate_full_queue')
  console.log('Simulated queue failure did not create an orphan booking')

  // Reject the CRM insert independently. The booking must remain committed.
  await run('CREATE UNIQUE INDEX simulate_crm_outage ON inbox ((1))')
  const two = await call('book', input(second))
  const pending = await waitForEvent(two.id, 1, false)
  const key = pending.payload.eventId
  await count('bookings', 2)
  await count('outbox', 2)
  await count('inbox', 1)
  // Wait until the dispatcher has persisted its retry deadline instead of
  // observing the intermediate ten-second lease.
  const keyParam = postgres ? '$1' : '?'
  const epoch = postgres ? 'floor(extract(epoch from clock_timestamp()))::bigint' : 'unixepoch()'
  const deadline = Date.now() + 5000
  while (true) {
    const record = await row(
      `SELECT next_attempt - ${epoch} AS remaining FROM outbox WHERE event_key=${keyParam}`,
      key,
    )
    if (Number(record.remaining) <= 2) break
    assert(Date.now() < deadline, 'Dispatcher did not persist its retry deadline')
    await delay(20)
  }
  await run('DROP INDEX simulate_crm_outage')
  const recovered = await waitForEvent(two.id, 2, true)
  assert.deepEqual(recovered.payload, pending.payload)
  await count('inbox', 2)
  const final = await row('SELECT payload FROM inbox WHERE event_key=' + keyParam, key)
  assert.deepEqual(JSON.parse(final.payload), pending.payload)
  console.log('CRM outage recovered automatically with the original payload')
} finally {
  await dispose()
}
