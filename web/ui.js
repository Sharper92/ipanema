// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
export {
  $,
  esc,
  icon,
  full,
  mobile,
  portrait,
  api,
  show,
  close,
  toast,
  handle,
  send,
  fields,
  phoneCode,
  lesson,
  formatDate,
  dateAt,
  clock,
  blank,
  logout,
  login,
  who,
  topbar,
  errorMsg,
  translate,
  week,
  cap,
  status,
}
const $ = (s, root = document) => root.querySelector(s)
const esc = (x) =>
  String(x ?? '').replace(
    /[<>"'&]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const icon = (name, size = 18) =>
  `<svg width="${size}" height="${size}" class="icon" aria-hidden="true"><use href="#icon-${name}"></use></svg>`
const full = (p) => esc(p.first + ' ' + p.last)
const mobile = (p) => esc(p.phone.replace(/^(\+7)(...)(...)(..)(..)$/, '$1 ($2) $3-$4-$5'))
const portrait = (p) =>
  ['anna', 'dmitry'].includes(p.slug)
    ? `<span aria-hidden="true" class="photo ${p.slug}"></span>`
    : `<span aria-hidden="true" class="photo">${esc(p.first[0] + p.last[0])}</span>`
const week = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const translate = { active: 'Предстоит', past: 'Прошло', cancelled: 'Отменено' }
const status = (b) => `<span class="tag ${b.status}">${translate[b.status]}</span>`
const cap = (s) => (s.capacity === 1 ? 'Индивидуально' : `Группа до ${s.capacity} чел.`)
const formatDate = (d, opts = { day: 'numeric', month: 'long' }) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { ...opts, timeZone: 'UTC' })
const dateAt = (d, n) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10)
const clock = (t) => `${t}–${String((+t.slice(0, 2) + 1) % 24).padStart(2, '0')}${t.slice(2)}`
const lesson = (b) =>
  `<div class="summary">${portrait(b.admin)}<div><strong>${esc(b.title)}</strong><span>${formatDate(b.date)}, ${clock(b.time)} мск</span><span>${full(b.admin)} · ${cap(b)}</span></div></div>`
const blank = (title, msg, cta = '', type = 'calendar-days') =>
  `<div class="blank">${icon(type, 30)}<h3>${title}</h3><p>${msg}</p>${cta}</div>`
async function api(path, data) {
  let response
  try {
    response = await fetch(
      '/api/' + path,
      data === undefined
        ? {}
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) },
    )
  } catch {
    throw Error('Нет связи с сервером. Проверьте соединение и повторите попытку.')
  }
  const body = await response.json().catch(() => ({}))
  if (!response.ok)
    throw Object.assign(Error(body.error || 'Не удалось выполнить запрос. Попробуйте ещё раз.'), {
      status: response.status,
    })
  return body
}

let timer
function toast(message) {
  const t = $('#toast')
  t.textContent = message
  t.className = 'shown'
  clearTimeout(timer)
  timer = setTimeout(() => {
    t.className = ''
  }, 3500)
}
const modal = $('#modal')
function close() {
  modal.close()
}
function show(title, html, cls = '') {
  modal.className = cls
  modal.innerHTML = `<div class="between"><h2 id="modal-title">${title}</h2><button class="plain" aria-label="Закрыть" data-close>${icon('x', 22)}</button></div>${html}`
  modal.querySelectorAll('[data-close]').forEach((x) => (x.onclick = close))
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  const first = $('input:not([type=hidden]):not([type=checkbox])', modal)
  if (first && !window.matchMedia('(pointer:coarse)').matches) first.focus()
}
const errorMsg = '<div class="error" role="alert"></div>'
async function handle(form, task) {
  if (form.dataset.busy) return
  form.dataset.busy = 1
  const submitter = $('[type=submit]', form),
    err = $('.error', form)
  if (submitter) submitter.disabled = true
  if (err) err.textContent = ''
  try {
    await task()
  } catch (e) {
    if (err && form.isConnected) {
      err.textContent = e.message
      err.scrollIntoView({ block: 'nearest' })
    } else toast(e.message)
  } finally {
    delete form.dataset.busy
    if (submitter) submitter.disabled = false
  }
}
function send(selector, callback) {
  const form = $(selector)
  form.oninput = () => {
    const error = $('.error', form)
    if (error) error.textContent = ''
  }
  form.onsubmit = (event) => {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(form))
    handle(form, () => callback(data))
  }
}
const fields = (p = {}) => `<div class="pair">
 <label>Имя<input name="first" autocomplete="off" placeholder="Имя" maxlength="64" required value="${esc(p.first)}"></label>
 <label>Фамилия<input name="last" autocomplete="off" placeholder="Фамилия" maxlength="64" required value="${esc(p.last)}"></label></div>`
const phoneCode = (
  p = {},
) => `<div class="demo">Это демо. Укажите вымышленные имя и телефон. Доступ по коду 0000 открыт всем.</div><label>Телефон<input type="tel" name="phone" autocomplete="off" placeholder="+7 (900) 000-00-00" maxlength="32" required value="${esc(p.phone)}"></label>
 <label>Код подтверждения<input name="code" class="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" title="Введите четыре цифры" placeholder="••••" required>
 <span class="hint">Тестовый код <b>0000</b>. СМС не отправляется.</span></label>`
function topbar(active) {
  $('#top').innerHTML = `<div class="wrap bar">
 <a href="/" class="brand"><img alt="" src="/assets/mark.svg" width="43" height="43"><span>Ипанема<small>Студия танцев</small></span></a>
 <nav><a href="/" class="${active === 'list' ? 'current' : ''}">${icon('calendar-days')}Расписание</a>
 <a href="/my" class="${active === 'my' ? 'current' : ''}">${icon('calendar-check')}Мои записи</a></nav>
 <a href="/studio" class="btn studio-link ${active === 'studio' ? 'selected' : ''}">${icon('user-round')}Кабинет студии</a></div>`
}
function who(p, title) {
  return `<div class="between account"><div><h1>${title}</h1><p>${full(p)} <span class="phone">${mobile(p)}</span></p></div>
 <button class="btn" id="logout">${icon('log-out', 17)}Выйти</button></div>`
}
function logout(role) {
  $('#logout').onclick = () =>
    handle($('#main'), async () => {
      await api('logout', { role })
      location.replace(location.pathname)
    })
}
function login(admin, registration = false, phone = '') {
  const switcher = admin
    ? `<div class="tabs"><button class="${registration ? '' : 'sel'}" id="in">Вход</button><button class="${registration ? 'sel' : ''}" id="up">Регистрация</button></div>`
    : ''
  const msg = admin
    ? registration
      ? 'Добавьте свои занятия и получите ссылку на календарь.'
      : 'Введите номер администратора, чтобы настроить занятия и посмотреть записи.'
    : 'Введите номер, который вы указали при записи. Здесь собраны занятия у всех преподавателей.'
  $('#main').innerHTML = `<div class="wrap auth"><div class="cover" aria-hidden="true"></div>
 <div class="form-area"><h1>${admin ? 'Кабинет студии' : 'Мои записи'}</h1>
 ${switcher}<p>${msg}</p>
 <form id="auth" class="stack">
 ${registration ? fields() + `<label>Название бизнеса <small>необязательно</small><input name="business" placeholder="Например, Ипанема" maxlength="80"></label>` : ''}
 ${phoneCode({ phone })}${errorMsg}
 <button type="submit" class="btn primary big">${registration ? 'Зарегистрироваться' : 'Войти'} </button></form>
 ${admin ? (registration ? '' : `<button id="demo" class="text-btn">Подставить данные Анны для проверки</button>`) : `<a class="text-btn" href="/">Выбрать занятие </a>`}
 </div></div>`
  if (admin) {
    $('#in').onclick = () => {
      if (registration) login(true, false, $('[name=phone]').value)
    }
    $('#up').onclick = () => {
      if (!registration) login(true, true, $('[name=phone]').value)
    }
    if (!registration)
      $('#demo').onclick = () => {
        $('[name=phone]').value = '+79000000001'
        $('[name=code]').value = '0000'
      }
  }
  send('#auth', async (d) => {
    if (registration) await api('register', d)
    else await api('login', { ...d, role: admin ? 'admin' : 'client' })
    location.reload()
  })
}
