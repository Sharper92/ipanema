// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import {
  $,
  esc,
  icon,
  full,
  portrait,
  api,
  show,
  close,
  toast,
  send,
  lesson,
  formatDate,
  clock,
  blank,
  logout,
  login,
  who,
  topbar,
  errorMsg,
  status,
} from './ui.js'
import { calendar } from './calendar.js'
import { studio } from './studio.js'

async function account(client) {
  document.title = 'Мои записи · Ипанема'
  const main = $('#main')
  const { bookings } = await api('bookings')
  const active = bookings.filter((b) => b.status === 'active')
  const past = bookings.filter((b) => b.status !== 'active').reverse()
  const list = (items) =>
    `<div class="rows">${items
      .map(
        (b) => `<article class="personal-row">
 <div><strong>${formatDate(b.date, { day: 'numeric', month: 'long', year: 'numeric' })}</strong><small>${clock(b.time)} мск</small></div>
 <div><h3>${esc(b.title)}</h3><small>${b.capacity === 1 ? 'Индивидуально' : 'В группе'}</small></div>
 <a href="/c/${encodeURIComponent(b.admin.slug)}" class="instructor">${portrait(b.admin)}<div>${full(b.admin)}<small>${esc(b.admin.business)}</small></div></a>
 ${b.status === 'active' ? `<button class="btn cancel" data-id="${b.id}">Отменить запись</button>` : status(b)}
 </article>`,
      )
      .join('')}</div>`
  main.innerHTML = `<div class="wrap client">${who(client, 'Мои записи')}
 <div class="between heading"><h2>Предстоящие занятия</h2><a href="/" class="btn">${icon('calendar-plus')}Записаться</a></div>
 ${active.length ? list(active) : blank('Свободное расписание', 'Выберите занятие в календаре студии.', `<a href="/" class="btn primary">К расписанию</a>`)}
 ${past.length ? `<h2 class="heading">История</h2>${list(past)}` : ''}</div>`
  logout('client')
  main.querySelectorAll('.cancel').forEach(
    (button) =>
      (button.onclick = () => {
        const id = +button.dataset.id
        const b = active.find((b) => b.id === id)
        show(
          'Отменить запись?',
          `${lesson(b)}<p>Место сразу станет доступно другим клиентам.</p>
   <form id="cancel">${errorMsg}<div class="pair"><button data-close type="button" class="btn">Оставить</button>
    <button class="btn primary" type="submit">Отменить запись</button></div></form>`,
        )
        send('#cancel', async () => {
          await api('cancel', { id })
          close()
          toast('Запись отменена. Место снова доступно.')
          await account(client)
        })
      }),
  )
}
async function start() {
  const path = location.pathname
  const role = path === '/studio' ? 'studio' : path === '/my' ? 'my' : 'list'
  topbar(role)
  const state = await api('state')
  if (role === 'list') return calendar(state, path.startsWith('/c/') ? path.slice(3) : '')
  document.title = (role === 'studio' ? 'Кабинет студии' : 'Мои записи') + ' · Ипанема'
  const owner = role === 'studio' ? 'admin' : 'client'
  window.addEventListener('focus', async () => {
    try {
      const next = await api('state')
      if (state[owner]?.phone !== next[owner]?.phone) location.reload()
    } catch (error) {
      toast(error.message)
    }
  })
  if (role === 'studio') return state.admin ? studio(state.admin) : login(true)
  return state.client ? account(state.client) : login(false)
}
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload()
})
start().catch((e) => {
  $('#main').innerHTML =
    `<div class="wrap">${blank('Не удалось открыть страницу', esc(e.message), '<a class="btn" href="/">Открыть расписание</a>', 'info')}</div>`
})
