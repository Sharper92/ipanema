// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { Miniflare } from 'miniflare'
import { parseArgs } from 'node:util'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
const { values } = parseArgs({
  options: { port: { type: 'string', default: '8787' }, data: { type: 'string', default: '.local/d1' } },
})
const mf = new Miniflare({
  host: '127.0.0.1',
  port: Number(values.port),
  modules: true,
  scriptPath: 'dist/server/index.js',
  compatibilityDate: '2026-03-01',
  d1Databases: { DB: 'ipanema-local' },
  d1Persist: resolve(values.data),
})
try {
  const db = await mf.getD1Database('DB')
  const dir = 'dist/.openai/drizzle'
  const current = await db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='admins'")
    .first()
  if (!current) {
    const files = (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort()
    const sql = (await Promise.all(files.map((n) => readFile(dir + '/' + n, 'utf8'))))
      .flatMap((s) => s.split('--> statement-breakpoint'))
      .map((s) => s.trim())
      .filter(Boolean)
    await db.batch(sql.map((s) => db.prepare(s)))
  }
  console.log((await mf.ready).href)
} catch (e) {
  await mf.dispose()
  throw e
}
for (const s of ['SIGINT', 'SIGTERM'])
  process.once(s, async () => {
    await mf.dispose()
    process.exit(0)
  })
