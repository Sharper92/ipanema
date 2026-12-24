// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// ONREZA terminates HTTPS. Plain HTTP is only used on an explicit loopback run.
import { createServer } from 'node:http'
import pg from 'pg'
import { classify, connections } from './connections.mjs'
import worker from '../dist/server/index.js'
import { createDB } from './db.mjs'
import { ensureSchema } from './initialize.mjs'

const local = process.env.IPANEMA_LOCAL === '1'
const host = local ? '127.0.0.1' : '0.0.0.0'
const port = Number(process.env.PORT ?? 3000)
const databaseURL = process.env.DATABASE_TLS_URL || process.env.DATABASE_URL
if (!databaseURL) throw Error('A database connection is required')
const connection = new URL(databaseURL)
// The public direct endpoint verifies both the certificate chain and hostname.
// The development harness can also supply an isolated local CA.
if (!local || process.env.DATABASE_TLS_URL) {
  connection.searchParams.set('sslmode', 'verify-full')
}
const pool = new pg.Pool({
  connectionString: connection.href,
  max: 5,
  idleTimeoutMillis: 15000,
  connectionTimeoutMillis: 6000,
  query_timeout: 15000,
  keepAlive: true,
})
pool.on('error', (err) => console.error('Idle connection closed', err.code))
const database = connections(pool)
const env = { DB: createDB(database) }
const payloadLimit = 65536
let ready = false

function reject(res, status, error) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify({ error }))
}

const server = createServer({ headersTimeout: 15000, requestTimeout: 30000 }, async (req, res) => {
  try {
    if (!ready) {
      req.resume()
      return reject(res, 503, 'Идёт подключение к базе. Повторите запрос через несколько секунд.')
    }
    const authority = req.headers.host
    if (!authority || !/^[a-z0-9.-]+(:[0-9]+)?$/i.test(authority) || !req.url.startsWith('/')) {
      req.resume()
      return reject(res, 400, 'Не удалось определить адрес.')
    }
    const url = (local ? 'http://' : 'https://') + authority + req.url
    const { method, headers } = req
    if (!['GET', 'POST', 'HEAD'].includes(method)) {
      req.resume()
      return reject(res, 405, 'Метод недоступен.')
    }
    if (method === 'GET' && req.url === '/healthz') {
      await database.query('SELECT 1 FROM admins LIMIT 0')
      res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'text/plain' })
      return res.end('ok')
    }
    // Bound even chunked uploads before buffering them for the Fetch API.
    let body
    if (method === 'POST') {
      const chunks = []
      let size = 0
      if (Number(headers['content-length']) > payloadLimit) {
        req.resume()
        return reject(res, 413, 'Слишком большой объём данных.')
      }
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length
        if (size > payloadLimit) {
          req.resume()
          return reject(res, 413, 'Слишком большой объём данных.')
        }
        chunks.push(chunk)
      }
      if (size) body = Buffer.concat(chunks)
    } else req.resume()
    const request = new Request(url, { method, headers, body })
    // Complete outbox work before acknowledging a request on a sleeping host.
    const response = await worker.fetch(request, env)
    const bytes = Buffer.from(await response.arrayBuffer())
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(method === 'HEAD' ? undefined : bytes)
  } catch (e) {
    console.error('HTTP request failed', e.code || e.name)
    if (!res.headersSent) reject(res, 503, 'Сервис временно недоступен.')
    else res.destroy()
  }
})
// HTTP readiness stays unavailable until the database has actually answered.
server.listen(port, host, async () => {
  try {
    await ensureSchema(database)
    await database.query('SELECT 1 FROM admins LIMIT 0')
    ready = true
    console.log('http://' + host + ':' + server.address().port)
  } catch (err) {
    console.error('Unable to verify database schema', classify(err))
    server.close()
    await pool.end()
    process.exitCode = 1
  }
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => pool.end()))
}
