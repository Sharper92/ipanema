// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// Only for throwaway PostgreSQL clusters. Each --data directory owns a distinct
// database, retained in that cluster so a server restart can test persistence.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import pg from 'pg'

async function prepareDatabase(data) {
  const url = process.env.IPANEMA_PG_URL || ''
  const port = /^postgresql:\/\/ipanema@127\.0\.0\.1:([1-9]\d{0,4})\/postgres$/.exec(url)?.[1]
  if (!port || Number(port) > 65535)
    throw Error('Set IPANEMA_PG_URL to postgresql://ipanema@127.0.0.1:PORT/postgres on a disposable cluster.')
  const local = (name) => new URL('/' + name, url).href
  let marker
  if (data) {
    await mkdir(data, { recursive: true })
    marker = join(data, 'pg-database')
    try {
      const name = await readFile(marker, 'utf8')
      if (!/^ipanema_test_[0-9a-f]{24}$/.test(name)) throw Error('Invalid test database marker')
      return local(name)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  const name = 'ipanema_test_' + randomBytes(12).toString('hex')
  const admin = new pg.Client({ connectionString: url })
  await admin.connect()
  try {
    await admin.query('CREATE DATABASE ' + name)
  } finally {
    await admin.end()
  }
  // The actual server must initialize this empty database before accepting requests.
  if (marker) await writeFile(marker, name, { flag: 'wx' })
  return local(name)
}

export async function launch({ port = '0', data } = {}) {
  const database = await prepareDatabase(data)
  const tls = new URL(database)
  if (process.env.IPANEMA_TEST_CA) {
    tls.searchParams.set('sslrootcert', process.env.IPANEMA_TEST_CA)
    tls.searchParams.set('sslmode', 'verify-full')
  }
  const child = spawn(process.execPath, ['release/index.cjs'], {
    env: {
      PORT: port,
      IPANEMA_LOCAL: '1',
      DATABASE_URL: process.env.IPANEMA_TEST_CA ? 'postgresql://127.0.0.1:1/unreachable' : database,
      ...(process.env.IPANEMA_TEST_CA ? { DATABASE_TLS_URL: tls.href } : {}),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(child, 'exit')
  const terminate = () => child.kill('SIGTERM')
  process.once('SIGINT', terminate)
  process.once('SIGTERM', terminate)
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) terminate()
    await exited
  }
  child.once('exit', () => {
    process.off('SIGINT', terminate)
    process.off('SIGTERM', terminate)
  })
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('PostgreSQL server startup timed out')), 15000)
      let output = ''
      child.stdout.on('data', (data) => {
        output = (output + data).slice(-4096)
        const match = output.match(/^(http:\/\/127\.0\.0\.1:\d+)\/?\r?\n/m)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(Error('PostgreSQL server exited during startup'))
      })
      child.once('error', reject)
    })
    return { origin, database, stop, exited }
  } catch (e) {
    await stop()
    throw e
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string' }, data: { type: 'string' } } })
  const server = await launch(values)
  console.log(server.origin)
  const [code, signal] = await server.exited
  process.exitCode = code ?? (signal === 'SIGTERM' ? 0 : 1)
}
