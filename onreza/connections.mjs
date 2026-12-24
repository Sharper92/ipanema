// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { setTimeout as wait } from 'node:timers/promises'

// Never log a driver error verbatim. It may contain connection details.
export function classify(error) {
  if (typeof error?.code === 'string' && /^[A-Z0-9_]{2,32}$/.test(error.code)) return error.code
  if (/SASL|SCRAM/i.test(error?.message)) return 'AUTHENTICATION'
  if (/terminated|closed|reset|socket hang up/i.test(error?.message)) return 'DISCONNECTED'
  if (/timeout|timed out/i.test(error?.message)) return 'TIMEOUT'
  if (/ssl|tls/i.test(error?.message)) return 'TLS'
  return 'UNEXPECTED'
}

// The database can wake up later than the HTTP process. Only acquiring a
// connection may be retried. Never replay a SQL invocation or a transaction.
export function connections(pool) {
  const recoverable = new Set([
    'DISCONNECTED',
    'TIMEOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EPIPE',
    '57P03',
    '57P01',
    '08001',
    '08006',
    '08003',
    '08000',
    '08004',
    '53300',
  ])
  async function connect() {
    const start = Date.now()
    for (let attempt = 0; ; attempt++) {
      try {
        return await pool.connect()
      } catch (error) {
        const reason = classify(error)
        if (!recoverable.has(reason) || Date.now() - start > 17500 || attempt >= 11) {
          console.error('Database connection unavailable', reason)
          throw error
        }
        if (attempt === 0) console.warn('Waiting for PostgreSQL', reason)
        await wait(Math.min(250 * 2 ** attempt, 2000))
      }
    }
  }
  async function query(text, values) {
    const client = await connect()
    try {
      return await client.query(text, values)
    } finally {
      client.release()
    }
  }
  return { connect, query }
}
