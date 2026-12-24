// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import {
  $,
  esc,
  icon,
  full,
  portrait,
  api,
  show,
  toast,
  send,
  fields,
  phoneCode,
  lesson,
  formatDate,
  dateAt,
  blank,
  errorMsg,
  week,
} from './ui.js'
export { calendar }

function options(items) {
  return items.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('')
}
function dropdown(id, title, items, mark) {
  return `<label class="dropdown">${icon(mark, 17)}<select id="${id}" aria-label="${title}">
 <option value="">${title}</option>${options(items)}</select>${icon('chevron-down', 16)}</label>`
}
const slotKey = (s) => s.admin.slug + '_' + s.date + '_' + s.time
const plural = (n) =>
  n % 10 === 1 && n % 100 !== 11
    ? 'место'
    : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14)
      ? 'места'
      : 'мест'
function card(s, mine, index) {
  const free = s.capacity - s.taken,
    single = s.capacity === 1
  const occupied = mine
    ? '<a class="btn booked" href="/my">' + icon('check') + 'Вы записаны</a>'
    : '<button class="btn" disabled>Мест нет</button>'
  return `<article class="slot${!free && !mine ? ' full' : ''}">
 <div class="time"><strong>${s.time}</strong><span>60 мин</span></div>
 <div class="lesson"><h3>${esc(s.title)}</h3><span>${icon(single ? 'user-round' : 'users-round', 16)}${single ? 'Индивидуально' : 'В группе'}</span></div>
 <div class="instructor">${portrait(s.admin)}<div>${full(s.admin)}${s.admin.business && s.admin.business !== 'Ипанема' ? `<small>${esc(s.admin.business)}</small>` : ''}</div></div>
 <div class="availability${!free ? ' taken' : ''}"><i></i>${free ? (single ? 'Свободно' : `${free} ${plural(free)} из ${s.capacity}`) : 'Всё занято'}</div>
 ${!free || mine ? occupied : `<button class="btn primary book" data-idx="${index}">Записаться</button>`}
 </article>`
}

async function calendar(state, slug) {
  let slots = [],
    mine = new Set(),
    chosen = '',
    page = 0,
    inflight = false
  const dates = Array.from({ length: 28 }, (_, i) => dateAt(state.today, i))
  const coaches = slug ? [{ slug }] : state.studios
  if (!coaches.length) throw Error('Календарь не найден. Проверьте ссылку или выберите другое занятие.')
  async function load() {
    const data = await Promise.all(coaches.map((a) => api('calendar/' + encodeURIComponent(a.slug))))
    if (slug) coaches[0] = data[0].admin
    slots = data
      .flatMap((c) => c.slots.map((s) => ({ ...s, admin: c.admin })))
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
    if (state.client) {
      const b = await api('bookings')
      mine = new Set(b.bookings.filter((b) => b.status === 'active').map(slotKey))
    } else mine = new Set()
  }
  await load()
  const filter = () =>
    slots.filter(
      (s) =>
        (!$('#teacher')?.value || s.admin.slug === $('#teacher').value) &&
        (!$('#type').value || ($('#type').value === 'solo') === (s.capacity === 1)) &&
        (!$('#dance').value || s.title === $('#dance').value),
    )
  const styles = () => [...new Set(slots.map((s) => s.title))].sort().map((v) => [v, v])
  const coach = coaches[0]
  document.title = slug ? `Расписание · ${coach.first} ${coach.last}` : 'Расписание занятий · Ипанема'
  $('#main').innerHTML = `<div class="wrap">
 <section class="hero${slug ? ' personal' : ''}">
 ${
   slug
     ? `<a href="/" class="back">Все занятия</a><h1>${full(coach)}</h1><p>${esc(coach.business || 'Личный календарь')}</p>`
     : `<h1>Расписание<br>занятий</h1><p>${icon('map-pin', 16)} Санкт-Петербург</p>`
 }
 </section>
 <div class="tools">
 <div class="month"><h2 id="month"></h2><button class="btn today">Сегодня</button></div>
 <div class="filters">
 ${
   slug
     ? ''
     : dropdown(
         'teacher',
         'Все преподаватели',
         coaches.map((a) => [
           a.slug,
           a.first + ' ' + a.last + (a.business && a.business !== 'Ипанема' ? ' · ' + a.business : ''),
         ]),
         'user-round',
       )
 }
 ${dropdown('dance', 'Все направления', styles(), 'list-filter')}
 ${dropdown(
   'type',
   'Все форматы',
   [
     ['group', 'В группе'],
     ['solo', 'Индивидуально'],
   ],
   'users-round',
 )}
 </div></div>
 <div class="days"></div>
 <div class="between day-label"><h2 id="day"></h2><span>${icon('clock-3', 16)}Московское время</span></div>
 <div class="slots"></div></div>`
  function choose(day) {
    chosen = day || state.today
    page = Math.max(0, Math.floor(dates.indexOf(chosen) / 7))
    draw()
  }
  function first(list) {
    return (list.find((s) => s.taken < s.capacity) || list[0])?.date
  }
  function draw() {
    const list = filter(),
      shown = list.filter((s) => s.date === chosen),
      days = dates.slice(page * 7, page * 7 + 7)
    const month = (d) => formatDate(d, { month: 'long' })
    const label =
      month(days[0]) === month(days[6])
        ? month(days[0])
        : month(days[0]) +
          (days[0].slice(0, 4) !== days[6].slice(0, 4) ? ' ' + days[0].slice(0, 4) : '') +
          ' – ' +
          month(days[6])
    $('#month').textContent = label[0].toUpperCase() + label.slice(1) + ' ' + days[6].slice(0, 4)
    $('.days').innerHTML =
      `<button class="prev btn" aria-label="Предыдущая неделя" ${page === 0 ? 'disabled' : ''}>${icon('chevron-left', 21)}</button>
   ${days
     .map((d) => {
       const available = list.some((s) => s.date === d && s.taken < s.capacity)
       return `<button class="day${available ? '' : ' muted'}" data-day="${d}" aria-label="${formatDate(d)}" aria-pressed="${d === chosen}">
    <span>${week[(new Date(d).getUTCDay() + 6) % 7]}</span><b>${+d.slice(8)}</b></button>`
     })
     .join('')}
   <button class="next btn" aria-label="Следующая неделя" ${page === 3 ? 'disabled' : ''}>${icon('chevron-right', 21)}</button>`
    const relative =
      chosen === dates[0]
        ? 'Сегодня'
        : chosen === dates[1]
          ? 'Завтра'
          : formatDate(chosen, { weekday: 'long' })
    $('#day').textContent = relative[0].toUpperCase() + relative.slice(1) + ', ' + formatDate(chosen)
    const other =
      first(list.filter((s) => s.date > chosen && s.taken < s.capacity)) ||
      first(list.filter((s) => s.date < chosen && s.taken < s.capacity))
    const alt = other
      ? `<button id="alt" class="btn">Открыть ${formatDate(other)} </button>`
      : `<button id="reset" class="btn">Сбросить фильтры</button>`
    $('.slots').innerHTML = shown.length
      ? shown.map((s, i) => card(s, mine.has(slotKey(s)), i)).join('')
      : blank('Занятий нет', 'Выберите другую дату или измените фильтры.', alt)
    if ($('#alt')) $('#alt').onclick = () => choose(other)
    if ($('#reset'))
      $('#reset').onclick = () => {
        document.querySelectorAll('.filters select').forEach((el) => {
          el.value = ''
          el.parentNode.classList.remove('filtered')
        })
        choose(first(slots))
      }
    $('.slots').onclick = (e) => {
      const button = e.target.closest('.book')
      if (button) book(shown[+button.dataset.idx])
    }
  }
  $('.days').onclick = (e) => {
    const el = e.target.closest('button')
    if (!el || el.disabled) return
    if (el.dataset.day) choose(el.dataset.day)
    else {
      const start = (page + (el.classList.contains('next') ? 1 : -1)) * 7
      const slice = dates.slice(start, start + 7)
      choose(first(filter().filter((s) => slice.includes(s.date))) || slice[0])
    }
  }
  $('.today').onclick = () => choose(state.today)
  $('.filters').onchange = (e) => {
    e.target.parentNode.classList.toggle('filtered', !!e.target.value)
    const list = filter()
    choose(list.some((s) => s.date === chosen) ? chosen : first(list) || chosen)
  }
  choose(first(slots))
  async function refresh() {
    if (inflight || document.hidden || $('#modal').open) return
    inflight = true
    try {
      const next = await api('state')
      if (state.today !== next.today || JSON.stringify(state.studios) !== JSON.stringify(next.studios)) {
        location.reload()
        return
      }
      const previous = JSON.stringify([slots, [...mine]])
      state = next
      await load()
      if (previous === JSON.stringify([slots, [...mine]])) return
      if ($('#modal').open) return
      const dance = $('#dance'),
        prior = dance.value
      dance.innerHTML = '<option value="">Все направления</option>' + options(styles())
      dance.value = prior
      if (!dance.value) {
        dance.value = ''
        dance.parentNode.classList.remove('filtered')
      }
      draw()
    } catch (e) {
      toast(e.message)
    } finally {
      inflight = false
    }
  }
  window.addEventListener('focus', refresh)
  setInterval(refresh, 15000)
  function book(s) {
    show(
      'Запись на занятие',
      `${lesson(s)}
   <form id="reserve" class="stack">${fields(state.client || {})}${phoneCode(state.client || {})}
   ${errorMsg}<button class="btn primary big" type="submit">Подтвердить запись</button></form>`,
    )
    send('#reserve', async (data) => {
      const { date, time, title, capacity, admin } = s
      try {
        await api('book', { ...data, slug: admin.slug, date, time, title, capacity })
      } catch (e) {
        if (e.status === 409 || e.status === 400)
          $('#modal').addEventListener('close', refresh, { once: true })
        throw e
      }
      show(
        'Вы записаны!',
        `${lesson(s)}<p>Запись сохранена. Отменить её можно в разделе «Мои записи» до начала занятия.</p>
    <div class="pair"><button data-close class="btn">К расписанию</button><a class="btn primary" href="/my">Мои записи </a></div>`,
      )
      $('#modal').addEventListener('close', refresh, { once: true })
    })
  }
}
