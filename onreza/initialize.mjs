// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import schema from './schema.sql'

// Bootstrap only a blank application database. No ALTERs, DROP statements or
// seed data. Competing instances must wait for the first transaction to commit.
export async function ensureSchema(pool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    await client.query("SET LOCAL lock_timeout = '10s'")
    await client.query('SELECT pg_advisory_xact_lock(39452, 0)')
    const { rows } = await client.query(
      'SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = current_schema()',
    )
    if (!rows.length) {
      await client.query(schema)
    } else {
      const expected = ['admins', 'sessions', 'bookings', 'outbox', 'inbox']
      if (!expected.every((name) => rows.some(({ tablename }) => tablename === name))) {
        throw Object.assign(new Error('Refusing to modify existing database'), { code: 'UNEXPECTED_SCHEMA' })
      }
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}
