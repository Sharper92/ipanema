// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
// Public API for D1 and PostgreSQL. No writes on first visit. The two example calendars are
// constants until an administrator explicitly publishes a replacement.
const EXAMPLES = [
  [
    'anna',
    'Анна',
    'Соколова',
    '+79000000001',
    [
      ['10:00', 'Сальса', 8],
      ['12:00', 'Бачата', 1],
      ['16:00', 'Латина', 6],
      ['18:00', 'Бачата', 8],
      ['19:30', 'Сальса', 1],
      ['21:00', 'Растяжка', 6],
    ],
  ],
  [
    'dmitry',
    'Дмитрий',
    'Орлов',
    '+79000000002',
    [
      ['11:00', 'Бачата', 6],
      ['17:00', 'Кизомба', 1],
      ['20:00', 'Сальса', 8],
    ],
  ],
].map(([slug, first, last, phone, lessons]) => ({
  slug,
  first,
  last,
  phone,
  business: 'Ипанема',
  version: 1,
  rules: Array.from({ length: 7 }, (_, i) =>
    lessons.map(([time, title, capacity]) => ({ day: i + 1, time, title, capacity })),
  ).flat(),
}))

const showAdmin = ({ slug, first, last, business }) => ({ slug, first, last, business })
const sessionTTL = 7 * 86400
const moscowTime = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 16)
const dateAtOffset = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10)
const weekDay = (date) => new Date(date).getUTCDay() || 7
const unix = () => Math.floor(Date.now() / 1000)
const sql = (db, text, ...values) => db.prepare(text).bind(...values)
const sqlite = {
  epoch: 'unixepoch()',
  localNow: "strftime('%Y-%m-%dT%H:%M','now','+3 hours')",
  matchingRule: `SELECT 1 FROM json_each(?) AS rule
          WHERE json_extract(rule.value,'$.day')=(CAST(strftime('%w',occupied.date) AS INTEGER)+6)%7+1
            AND json_extract(rule.value,'$.time')=occupied.time
            AND json_extract(rule.value,'$.title')=occupied.title
            AND (json_extract(rule.value,'$.capacity')=1)=occupied.individual
            AND json_extract(rule.value,'$.capacity')>=occupied.taken`,
  eventPayload: "json_set(?, '$.bookingId', id)",
}
const dialect = (db) => db.dialect ?? sqlite
// D1 provides serial transactions for batches. PostgreSQL uses a per-calendar
// write lock and a stable snapshot when reading related sets of rows.
const calendarWrite = (db, slug, statements) =>
  db.calendarWrite ? db.calendarWrite(slug, statements) : db.batch(statements)
const snapshot = (db, statements) => (db.snapshot ? db.snapshot(statements) : db.batch(statements))

class RequestProblem extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
function fail(status, message) {
  throw new RequestProblem(status, message)
}
function badInput(message = 'Проверьте формат отправленных данных.') {
  fail(400, message)
}
function conflict(message) {
  fail(409, message)
}
function needLogin() {
  fail(401, 'Войдите в личный кабинет.')
}
function shape(data, keys) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !keys.includes(k))
  )
    badInput()
}

function validText(value, maxLength) {
  return (
    typeof value === 'string' && Array.from(value).length <= maxLength && !/[\p{Cc}\p{Cs}\uFFFD]/u.test(value)
  )
}

function verifiedPhone({ phone, code }) {
  if (typeof phone !== 'string') badInput('Укажите телефон.')
  const digits = phone.trim().replace(/[\s.()‐‑–-]/g, '')
  if (!/^(?:\+?7|8)?\d{10}$/.test(digits)) badInput('Укажите 10 цифр номера после +7.')
  if (code !== '0000') badInput('Неверный код подтверждения. Для проверки используйте 0000.')
  return '+7' + digits.slice(-10)
}

function verifiedPerson(data) {
  for (const name of [data.first, data.last]) {
    if (!validText(name, 64) || !/\p{L}/u.test(name)) badInput('Укажите имя и фамилию до 64 символов каждое.')
  }
  return { first: data.first.trim(), last: data.last.trim(), phone: verifiedPhone(data) }
}

function validateRules(rules) {
  if (!Array.isArray(rules) || !rules.length) badInput('Добавьте хотя бы одно занятие в расписание.')
  const result = rules
    .map((r) => {
      shape(r, ['day', 'time', 'title', 'capacity'])
      const { day, time, title, capacity } = r
      if (!Number.isInteger(day) || day < 1 || day > 7) badInput('Выберите день недели.')
      if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || time > '23:00')
        badInput('Укажите время начала от 00:00 до 23:00 в формате ЧЧ:ММ.')
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 50)
        badInput('На занятие можно записать от 1 до 50 человек.')
      if (!validText(title, 80) || !title.trim()) badInput('Укажите название занятия от 1 до 80 символов.')
      return { day, time, title: title.trim(), capacity }
    })
    .sort((a, b) => a.day - b.day || a.time.localeCompare(b.time))
  let end = -1
  for (const { day, time } of result) {
    const start = day * 1440 + Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
    if (start < end)
      badInput(`Занятие в ${time} пересекается с предыдущим. Между началами нужен как минимум час.`)
    end = start + 60
  }
  return result
}

const hex = (bytes) => Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
const tokenHash = async (token) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))

async function session(request, role) {
  if (role !== 'client' && role !== 'admin') badInput('Выберите роль для входа.')
  const key = 'ipanema_' + role + '='
  const cookie = (request.headers.get('Cookie') || '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(key))
  const token = cookie?.slice(key.length)
  return token && /^[0-9a-f]{64}$/.test(token) ? await tokenHash(token) : ''
}

async function identity(db, request, role, required = true) {
  const digest = await session(request, role)
  const account =
    digest &&
    (await sql(
      db,
      `SELECT phone FROM sessions WHERE digest=? AND role=? AND expires>${dialect(db).epoch}`,
      digest,
      role,
    ).first())
  if (!account && required) needLogin()
  return account ? { digest, phone: account.phone } : null
}

// Issue the cookie only if its associated transaction succeeded. The guard
// links session rotation to the newly stored booking/registration, if any.
async function rotate(db, request, headers, role, phone, guard = '1=1', params = []) {
  const previous = await session(request, role)
  const token = phone ? hex(crypto.getRandomValues(new Uint8Array(32))) : ''
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
  headers.set(
    'Set-Cookie',
    `ipanema_${role}=${token}; Path=/api/; Max-Age=${phone ? sessionTTL : 0}; HttpOnly; SameSite=Lax${secure}`,
  )
  const ops = [
    sql(
      db,
      `DELETE FROM sessions WHERE (expires<=${dialect(db).epoch} OR
    (role=? AND digest=?)) AND (${guard})`,
      role,
      previous,
      ...params,
    ),
  ]
  if (phone) {
    ops.push(
      sql(
        db,
        `INSERT INTO sessions (digest,role,phone,expires)
      SELECT ?,?,?,${dialect(db).epoch}+? WHERE ${guard}`,
        await tokenHash(token),
        role,
        phone,
        sessionTTL,
        ...params,
      ),
    )
  }
  return ops
}

function adminFrom(row, demo) {
  return row ? { ...row, rules: JSON.parse(row.rules) } : demo
}

async function owner(db, request, required = true) {
  const user = await identity(db, request, 'admin', required)
  if (!user) return null
  const row = await sql(db, 'SELECT * FROM admins WHERE phone=?', user.phone).first()
  const profile = adminFrom(
    row,
    EXAMPLES.find((a) => a.phone === user.phone),
  )
  if (!profile) needLogin()
  return { ...user, profile }
}

async function state(db, request) {
  const adminUser = await owner(db, request, false)
  const clientUser = await identity(db, request, 'client', false)
  const client =
    clientUser &&
    (await sql(
      db,
      `SELECT first,last,phone FROM bookings
    WHERE phone=? ORDER BY id DESC LIMIT 1`,
      clientUser.phone,
    ).first())
  // The landing page advertises only the two studio examples. Other
  // calendars are accessed with their own share URL, never by enumeration.
  return {
    today: moscowTime().slice(0, 10),
    admin: adminUser?.profile ?? null,
    client,
    studios: EXAMPLES.map(showAdmin),
  }
}

async function register(db, request, headers, data) {
  shape(data, ['first', 'last', 'phone', 'code', 'business'])
  const { first, last, phone } = verifiedPerson(data)
  const business = data.business ?? ''
  if (!validText(business, 80)) badInput('Название бизнеса должно быть не длиннее 80 символов.')
  const slug = crypto.randomUUID().replaceAll('-', '')
  const exists = 'Этот номер уже зарегистрирован. Выберите вход для администратора.'
  if (EXAMPLES.some((a) => a.phone === phone)) conflict(exists)
  const [created] = await db.batch([
    sql(
      db,
      `INSERT INTO admins (slug,phone,first,last,business)
      VALUES (?,?,?,?,?) ON CONFLICT(phone) DO NOTHING RETURNING slug`,
      slug,
      phone,
      first,
      last,
      business.trim(),
    ),
    ...(await rotate(db, request, headers, 'admin', phone, 'EXISTS (SELECT 1 FROM admins WHERE slug=?)', [
      slug,
    ])),
  ])
  if (!created.results.length) conflict(exists)
  return {}
}

async function login(db, request, headers, data) {
  shape(data, ['role', 'phone', 'code'])
  const { role } = data
  const phone = verifiedPhone(data)
  if (role === 'admin') {
    if (
      !EXAMPLES.some((a) => a.phone === phone) &&
      !(await sql(db, 'SELECT 1 FROM admins WHERE phone=?', phone).first())
    )
      fail(404, 'Администратор не найден. Зарегистрируйтесь или проверьте номер.')
  } else if (role === 'client') {
    if (!(await sql(db, 'SELECT 1 FROM bookings WHERE phone=? LIMIT 1', phone).first()))
      fail(404, 'Записей на этот номер пока нет. Сначала выберите занятие в расписании.')
  } else badInput('Выберите роль для входа.')
  await db.batch(await rotate(db, request, headers, role, phone))
  return {}
}

const stale = 'Расписание изменилось в другом окне. Обновите страницу и проверьте изменения.'
const changedSlot = 'Занятие изменилось. Обновите расписание и выберите время заново.'
const unavailable = 'Это время недоступно. Обновите расписание и выберите другое занятие.'

async function publish(db, request, data) {
  const { profile: a, digest } = await owner(db, request)
  shape(data, ['slug', 'version', 'rules'])
  if (data.slug && data.slug !== a.slug)
    conflict('В другом окне изменился аккаунт администратора. Обновите страницу.')
  if (!Number.isSafeInteger(data.version)) badInput('Не указана версия расписания.')
  if (data.version !== a.version) conflict(stale)
  const rules = validateRules(data.rules)
  const json = JSON.stringify(rules)
  // One conditional write validates the live session, revision and all occupied
  // future classes. In particular a booking racing a deletion cannot be erased.
  const change = sql(
    db,
    `
    INSERT INTO admins (slug,phone,first,last,business,version,rules)
    SELECT ?,?,?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM sessions WHERE digest=? AND role='admin' AND phone=? AND expires>${dialect(db).epoch})
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT date,time,title,capacity=1 AS individual,CAST(count(*) AS INTEGER) AS taken
          FROM bookings WHERE slug=? AND cancelled=0 AND date||'T'||time>${dialect(db).localNow}
          GROUP BY date,time,title,capacity=1
        ) AS occupied
        WHERE NOT EXISTS (
          ${dialect(db).matchingRule}
        )
      )
    ON CONFLICT(slug) DO UPDATE SET version=excluded.version,rules=excluded.rules
      WHERE admins.version=? AND admins.phone=excluded.phone
    RETURNING version`,
    a.slug,
    a.phone,
    a.first,
    a.last,
    a.business,
    a.version + 1,
    json,
    digest,
    a.phone,
    a.slug,
    json,
    a.version,
  )
  const [updated] = await calendarWrite(db, a.slug, [change])

  if (!updated.results.length) {
    // Diagnostic reads only. The rejected write did not mutate the calendar.
    const current = await owner(db, request)
    if (current.profile.version !== a.version) conflict(stale)
    const { results } = await sql(
      db,
      `SELECT date,time,title,capacity=1 AS individual,CAST(count(*) AS INTEGER) AS taken
      FROM bookings WHERE slug=? AND cancelled=0 AND date||'T'||time>${dialect(db).localNow}
      GROUP BY date,time,title,capacity=1 ORDER BY date,time`,
      a.slug,
    ).all()
    const blocked = results.find(
      (b) =>
        !rules.some(
          (r) =>
            r.day === weekDay(b.date) &&
            r.time === b.time &&
            r.title === b.title &&
            (r.capacity === 1) === Boolean(b.individual) &&
            r.capacity >= b.taken,
        ),
    )
    if (blocked) {
      const { date, time, title, taken } = blocked
      conflict(
        `На «${title}» ${date.slice(8)}.${date.slice(5, 7)} в ${time} уже записано ${taken} чел. Сохраните время, название, формат и достаточно мест.`,
      )
    }
    conflict(stale)
  }
  return {}
}

function published(row, slug) {
  const a = adminFrom(
    row,
    EXAMPLES.find((demo) => demo.slug === slug),
  )
  if (!a?.version) fail(404, 'Расписание не найдено или ещё не опубликовано.')
  return a
}

async function calendar(db, slug) {
  const now = moscowTime(),
    today = now.slice(0, 10)
  const [accounts, counts] = await snapshot(db, [
    sql(db, 'SELECT * FROM admins WHERE slug=?', slug),
    sql(
      db,
      `SELECT date,time,CAST(count(*) AS INTEGER) AS taken FROM bookings WHERE slug=? AND cancelled=0
      AND date>=? AND date<? GROUP BY date,time`,
      slug,
      today,
      dateAtOffset(today, 28),
    ),
  ])
  const a = published(accounts.results[0], slug)
  const seats = new Map(counts.results.map((s) => [s.date + 'T' + s.time, s.taken]))
  const slots = []
  for (let i = 0; i < 28; i++) {
    const date = dateAtOffset(today, i),
      day = weekDay(date)
    for (const r of a.rules) {
      const key = date + 'T' + r.time
      if (r.day === day && key > now) slots.push({ ...r, date, taken: seats.get(key) ?? 0 })
    }
  }
  return { admin: showAdmin(a), slots }
}

async function book(db, request, headers, data) {
  shape(data, ['slug', 'date', 'time', 'first', 'last', 'phone', 'code', 'title', 'capacity'])
  const client = verifiedPerson(data)
  const { slug, date, time } = data
  const now = moscowTime(),
    today = now.slice(0, 10)
  if (
    typeof slug !== 'string' ||
    !/^[a-z0-9-]+$/.test(slug) ||
    typeof time !== 'string' ||
    typeof date !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    dateAtOffset(date, 0) !== date ||
    date + 'T' + time <= now ||
    date >= dateAtOffset(today, 28)
  )
    badInput(unavailable)
  const a = published(await sql(db, 'SELECT * FROM admins WHERE slug=?', slug).first(), slug)
  const lesson = a.rules.find((r) => r.day === weekDay(date) && r.time === time)
  if (!lesson) badInput(unavailable)
  const { title, capacity } = lesson
  if (('title' in data && data.title !== title) || ('capacity' in data && data.capacity !== capacity))
    conflict(changedSlot)

  const eventId = crypto.randomUUID(),
    createdAt = new Date().toISOString(),
    admin = showAdmin(a)
  const payload = JSON.stringify({
    type: 'booking.created',
    eventId,
    createdAt,
    admin,
    client,
    date,
    time,
    title,
    capacity,
    durationMinutes: 60,
    timezone: 'Europe/Moscow',
  })
  // Inside the transaction, recheck the revision and the actual number
  // of active seats at INSERT time. Subsequent writes are tied to the new key.
  const [created] = await calendarWrite(db, slug, [
    sql(
      db,
      `INSERT INTO bookings (event_key,slug,admin,first,last,phone,date,time,title,capacity)
      SELECT ?,?,?,?,?,?,?,?,?,?
      WHERE coalesce((SELECT version FROM admins WHERE slug=?),?)=?
        AND ?>${dialect(db).localNow}
        AND (SELECT count(*) FROM bookings WHERE slug=? AND date=? AND time=? AND cancelled=0)<?
        AND NOT EXISTS (SELECT 1 FROM bookings WHERE slug=? AND date=? AND time=? AND phone=? AND cancelled=0)
      RETURNING id`,
      eventId,
      slug,
      JSON.stringify(admin),
      client.first,
      client.last,
      client.phone,
      date,
      time,
      title,
      capacity,
      slug,
      EXAMPLES.some((d) => d.slug === slug) ? 1 : -1,
      a.version,
      date + 'T' + time,
      slug,
      date,
      time,
      capacity,
      slug,
      date,
      time,
      client.phone,
    ),
    sql(
      db,
      `INSERT INTO outbox (booking_id,event_key,created_at,payload)
      SELECT id,event_key,?,${dialect(db).eventPayload} FROM bookings WHERE event_key=?`,
      createdAt,
      payload,
      eventId,
    ),
    ...(await rotate(
      db,
      request,
      headers,
      'client',
      client.phone,
      'EXISTS (SELECT 1 FROM bookings WHERE event_key=?)',
      [eventId],
    )),
  ])
  if (!created.results.length) {
    const updated = await sql(db, 'SELECT version FROM admins WHERE slug=?', slug).first()
    if ((updated?.version ?? 1) !== a.version || date + 'T' + time <= moscowTime()) conflict(changedSlot)
    if (
      await sql(
        db,
        `SELECT 1 FROM bookings WHERE slug=? AND date=? AND time=? AND phone=?
      AND cancelled=0`,
        slug,
        date,
        time,
        client.phone,
      ).first()
    )
      conflict('Вы уже записаны на это занятие. Подробности есть в разделе «Мои записи».')
    conflict('Все места уже заняты. Выберите другое время.')
  }
  return { id: created.results[0].id }
}

async function cancel(db, request, data) {
  const { digest, phone } = await identity(db, request, 'client')
  shape(data, ['id'])
  if (!Number.isSafeInteger(data.id) || data.id < 1) badInput('Укажите номер записи.')
  const cancelled = await sql(
    db,
    `UPDATE bookings SET cancelled=1
    WHERE id=CAST(? AS BIGINT) AND phone=? AND cancelled=0 AND date||'T'||time>${dialect(db).localNow}
    AND EXISTS (SELECT 1 FROM sessions WHERE digest=? AND role='client' AND phone=? AND expires>${dialect(db).epoch})
    RETURNING id`,
    data.id,
    phone,
    digest,
    phone,
  ).first()
  if (!cancelled) {
    await identity(db, request, 'client')
    const row = await sql(
      db,
      'SELECT cancelled FROM bookings WHERE id=CAST(? AS BIGINT) AND phone=?',
      data.id,
      phone,
    ).first()
    if (!row) fail(404, 'Запись не найдена.')
    conflict(row.cancelled ? 'Эта запись уже отменена.' : 'После начала занятия отмена недоступна.')
  }
  return {}
}

function publicBooking(b, now) {
  return {
    id: b.id,
    admin: JSON.parse(b.admin),
    client: { first: b.first, last: b.last, phone: b.phone },
    date: b.date,
    time: b.time,
    title: b.title,
    capacity: b.capacity,
    status: b.cancelled ? 'cancelled' : b.date + 'T' + b.time <= now ? 'past' : 'active',
  }
}

async function clientBookings(db, request) {
  const { phone } = await identity(db, request, 'client')
  const { results } = await sql(db, 'SELECT * FROM bookings WHERE phone=? ORDER BY date,time,id', phone).all()
  const now = moscowTime()
  return { bookings: results.map((b) => publicBooking(b, now)) }
}

async function dashboard(db, request) {
  const {
    profile: { slug },
  } = await owner(db, request)
  const [booked, events] = await snapshot(db, [
    sql(db, 'SELECT * FROM bookings WHERE slug=? ORDER BY date,time,id', slug),
    sql(
      db,
      `SELECT o.* FROM outbox o JOIN bookings b ON o.booking_id=b.id
      WHERE b.slug=? ORDER BY o.booking_id DESC`,
      slug,
    ),
  ])
  const now = moscowTime()
  return {
    bookings: booked.results.map((b) => publicBooking(b, now)),
    events: events.results.map((e) => ({
      id: e.booking_id,
      bookingId: e.booking_id,
      type: 'booking.created',
      attempts: e.attempts,
      delivered: Boolean(e.delivered),
      payload: JSON.parse(e.payload),
      createdAt: e.created_at,
    })),
  }
}

// Private CRM simulator. This handler receives a Web Request directly, with
// no public route, DNS lookup or outbound network request. A lost response
// can be retried safely. A mismatched duplicate must not replace the first copy.
async function crmReceiver(db, request) {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  const key = request.headers.get('Idempotency-Key')
  const body = await request.text()
  const event = JSON.parse(body)
  if (!key || key !== event.eventId || event.type !== 'booking.created')
    return new Response(null, { status: 400 })
  const [, stored] = await db.batch([
    sql(
      db,
      `INSERT INTO inbox (event_key,payload,received_at) VALUES (?,?,?)
      ON CONFLICT(event_key) DO NOTHING`,
      key,
      body,
      new Date().toISOString(),
    ),
    sql(db, 'SELECT payload FROM inbox WHERE event_key=?', key),
  ])
  return new Response(null, { status: stored.results[0]?.payload === body ? 204 : 409 })
}

// Short-lived Workers have no resident timer. Resume pending deliveries after
// bookings and on subsequent visits. A crashed worker's lease expires in 10 s.
async function drain(db) {
  const { results } = await sql(
    db,
    `SELECT booking_id FROM outbox WHERE delivered=0
    AND next_attempt<=? ORDER BY next_attempt,booking_id LIMIT 5`,
    unix(),
  ).all()
  for (const { booking_id: id } of results) {
    const claimed = await sql(
      db,
      `UPDATE outbox SET attempts=attempts+1,next_attempt=${dialect(db).epoch}+10
      WHERE booking_id=? AND delivered=0 AND next_attempt<=${dialect(db).epoch}
      RETURNING event_key,payload,attempts`,
      id,
    ).first()
    if (!claimed) continue
    let delivered = false
    try {
      const response = await crmReceiver(
        db,
        new Request('https://crm.invalid/webhook', {
          method: 'POST',
          body: claimed.payload,
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': claimed.event_key },
        }),
      )
      delivered = response.ok
    } catch {
      console.warn('Приёмник CRM временно недоступен. Событие осталось в очереди.')
    }
    const delay = 2 ** Math.min(claimed.attempts, 6)
    await sql(
      db,
      `UPDATE outbox SET delivered=?,next_attempt=${dialect(db).epoch}+?
      WHERE booking_id=? AND attempts=? AND delivered=0`,
      delivered ? 1 : 0,
      delay,
      id,
      claimed.attempts,
    ).run()
  }
}

async function route(db, request, headers, path) {
  const method = request.method === 'HEAD' ? 'GET' : request.method
  let data
  if (method === 'POST') {
    try {
      data = await request.json()
    } catch {
      badInput()
    }
  }
  switch (method + ' ' + path) {
    case 'GET /api/state':
      return state(db, request)
    case 'GET /api/dashboard':
      return dashboard(db, request)
    case 'GET /api/bookings':
      return clientBookings(db, request)
    case 'POST /api/login':
      return login(db, request, headers, data)
    case 'POST /api/register':
      return register(db, request, headers, data)
    case 'POST /api/schedule':
      return publish(db, request, data)
    case 'POST /api/book':
      return book(db, request, headers, data)
    case 'POST /api/cancel':
      return cancel(db, request, data)
    case 'POST /api/logout':
      shape(data, ['role'])
      await db.batch(await rotate(db, request, headers, data.role, null))
      return {}
    default:
      if (method === 'GET' && /^\/api\/calendar\/[a-z0-9-]+$/.test(path))
        return calendar(db, path.slice('/api/calendar/'.length))
      fail(404, 'Метод API не найден.')
  }
}

export async function api(request, env, ctx) {
  const headers = new Headers({ 'Cache-Control': 'no-store' })
  try {
    const path = new URL(request.url).pathname
    const result = await route(env.DB, request, headers, path)
    if (['/api/book', '/api/dashboard', '/api/state', '/api/bookings'].includes(path)) {
      const work = drain(env.DB).catch(() => console.warn('Отправка webhook отложена.'))
      if (ctx?.waitUntil) ctx.waitUntil(work)
      else await work
    }
    return Response.json(result, { headers })
  } catch (error) {
    headers.delete('Set-Cookie')
    if (error instanceof RequestProblem)
      return Response.json({ error: error.message }, { status: error.status, headers })
    console.error('Внутренняя ошибка API', error?.name)
    return Response.json(
      { error: 'Не удалось выполнить запрос. Повторите попытку.' },
      { status: 500, headers },
    )
  }
}
