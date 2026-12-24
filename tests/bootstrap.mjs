// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// Initial launch, concurrent startup and a defensive failure on an unrelated database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { createServer, connect } from 'node:net'

const url = process.env.IPANEMA_PG_URL
assert.match(url, /^postgresql:\/\/ipanema@127\.0\.0\.1:[1-9]\d{0,4}\/postgres$/)
const admin = new pg.Client({ connectionString: url })
await admin.connect()
const name = 'ipanema_test_' + randomBytes(12).toString('hex')
await admin.query('CREATE DATABASE ' + name)
await admin.end()
const database = new URL('/' + name, url).href
const db = new pg.Client({ connectionString: database })
await db.connect()
const children = []
const start = () => {
  const child = spawn(process.execPath, ['release/index.cjs'], {
    env: { IPANEMA_LOCAL: '1', DATABASE_URL: database, PORT: '0' },
  })
  children.push(child)
  return child
}
try {
  const starters = [start(), start()]
  const endpoints = await Promise.all(
    starters.map(async (server) => {
      const [out] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) })
      return String(out).trim()
    }),
  )
  for (const address of endpoints) {
    assert.equal(await (await fetch(address + '/healthz')).text(), 'ok')
    assert.equal((await (await fetch(address + '/api/state')).json()).studios.length, 2)
    async function* chunks() {
      for (let i = 0; i < 9; i++) {
        yield Buffer.alloc(8192)
        await sleep(1)
      }
    }
    const over = await fetch(address + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: chunks(),
      duplex: 'half',
    })
    assert.equal(over.status, 413)
  }
  console.log('Concurrent initial startup and chunked 64 KiB limit OK')
  await Promise.all(
    starters.map(async (child) => {
      child.kill()
      await once(child, 'exit')
    }),
  )
  // The TCP endpoint accepts and drops handshakes until the real server wakes.
  let attempts = 0
  const pause = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    if (++attempts <= 3) return socket.destroy()
    const upstream = connect(Number(new URL(database).port), '127.0.0.1')
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  pause.listen(0, '127.0.0.1')
  await once(pause, 'listening')
  try {
    const slow = new URL(database)
    slow.port = pause.address().port
    const resumed = spawn(process.execPath, ['release/index.cjs'], {
      env: { IPANEMA_LOCAL: '1', DATABASE_URL: slow.href, PORT: '0' },
    })
    children.push(resumed)
    let warnings = ''
    resumed.stderr.on('data', (d) => (warnings += d))
    const [out] = await once(resumed.stdout, 'data', { signal: AbortSignal.timeout(15000) })
    const address = String(out).trim()
    assert.equal((await fetch(address + '/healthz')).status, 200)
    assert.match(warnings, /Waiting for PostgreSQL/)
    assert.equal(attempts, 4)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM bookings')).rows[0].n, 0)
    resumed.kill()
    await once(resumed, 'exit')
    console.log('Recovered from three failed PostgreSQL handshakes without replaying writes')
  } finally {
    pause.close()
  }
  const other = 'ipanema_test_' + randomBytes(12).toString('hex')
  const temp = new pg.Client({ connectionString: url })
  await temp.connect()
  await temp.query('CREATE DATABASE ' + other)
  await temp.end()
  const otherUrl = new URL('/' + other, url).href
  const guarded = new pg.Client({ connectionString: otherUrl })
  await guarded.connect()
  try {
    await guarded.query('CREATE TABLE unrelated AS SELECT 42 AS n')
    const child = spawn(process.execPath, ['release/index.cjs'], {
      env: { IPANEMA_LOCAL: '1', DATABASE_URL: otherUrl, PORT: '0' },
    })
    children.push(child)
    let msg = ''
    child.stderr.on('data', (d) => (msg += d))
    const [status] = await once(child, 'exit', { signal: AbortSignal.timeout(10000) })
    assert.equal(status, 1)
    assert.match(msg, /UNEXPECTED_SCHEMA/)
    assert.equal((await guarded.query('SELECT n FROM unrelated')).rows[0].n, 42)
    assert.equal(
      (await guarded.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows.length,
      1,
    )
    console.log('Non-empty unrelated database left unchanged')
  } finally {
    await guarded.end()
  }
} finally {
  for (const child of children) if (child.exitCode === null && !child.killed) child.kill()
  await db.end()
}
