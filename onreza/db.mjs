// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// PostgreSQL counterparts of the SQLite expressions used by the shared API.
// The clock is evaluated at statement start, after any calendar lock wait.
const dialect = {
  epoch: 'floor(extract(epoch FROM statement_timestamp()))::bigint',
  localNow: `to_char(statement_timestamp() AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD"T"HH24:MI')`,
  matchingRule: `SELECT 1 FROM jsonb_to_recordset(?::jsonb)
          AS rule(day integer, time text, title text, capacity integer)
          WHERE rule.day=extract(isodow FROM occupied.date::date)
            AND rule.time=occupied.time
            AND rule.title=occupied.title
            AND (rule.capacity=1)=occupied.individual
            AND rule.capacity>=occupied.taken`,
  eventPayload: `jsonb_set(?::jsonb, '{bookingId}', to_jsonb(id))::text`,
}

export function createDB(pool) {
  function prepare(sql) {
    // All '?' in the application's SQL are positional parameters. Values
    // always travel separately from the query text, including JSON payloads.
    let count = 0
    const text = sql.replaceAll('?', () => '$' + ++count)
    function bind(...values) {
      if (count !== values.length) throw Error('SQL parameter count mismatch')
      const execute = async (client) => ({ results: (await client.query(text, values)).rows })
      const all = () => execute(pool)
      const first = async () => (await all()).results[0] ?? null
      return { execute, all, first, run: all }
    }
    return count ? { bind } : { bind, ...bind() }
  }

  async function transaction(statements, readOnly, slug) {
    const client = await pool.connect()
    let discard = false
    try {
      await client.query(
        readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN ISOLATION LEVEL READ COMMITTED',
      )
      if (slug !== undefined) {
        // The demo calendars initially have no row to lock. Use the same
        // transaction-scoped lock for publishing and booking. A separate
        // statement at READ COMMITTED then sees the previous writer's commit.
        await client.query('SELECT pg_advisory_xact_lock(39452, hashtext($1))', [slug])
      }
      const results = []
      for (const statement of statements) results.push(await statement.execute(client))
      await client.query('COMMIT')
      return results
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
      throw error
    } finally {
      client.release(discard)
    }
  }

  return {
    dialect,
    prepare,
    batch: (statements) => transaction(statements, false),
    calendarWrite: (slug, statements) => transaction(statements, false, slug),
    snapshot: (statements) => transaction(statements, true),
  }
}
