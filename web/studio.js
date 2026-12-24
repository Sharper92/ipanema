// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import {
  $,
  esc,
  icon,
  full,
  mobile,
  api,
  show,
  close,
  toast,
  handle,
  send,
  formatDate,
  clock,
  blank,
  logout,
  who,
  errorMsg,
  week,
  cap,
  status,
} from './ui.js'
export { studio }

function grouped(rules) {
  const groups = new Map()
  for (const { day, time, title, capacity } of rules) {
    const key = JSON.stringify([time, title, capacity])
    if (!groups.has(key)) groups.set(key, { time, title, capacity, days: [] })
    groups.get(key).days.push(day)
  }
  return [...groups.values()].sort((a, b) => a.time.localeCompare(b.time) || a.days[0] - b.days[0])
}
function expand(list) {
  return list.flatMap(({ days, ...rest }) => days.map((day) => ({ day, ...rest })))
}
function row(item, index) {
  return `<article class="rule">
 <strong>${clock(item.time)}</strong>
 <div><h3>${esc(item.title)}</h3><span>${cap(item)}</span></div>
 <div class="rule-days">${item.days.length === 7 ? 'Ежедневно' : item.days.map((d) => week[d - 1]).join(', ')}</div>
 <div class="actions">
 <button class="plain" data-edit="${index}" aria-label="Изменить занятие">${icon('pencil')}</button>
 <button class="plain" data-delete="${index}" aria-label="Удалить из расписания">${icon('trash')}</button>
 </div></article>`
}
function editRule(current, save) {
  const g = current || { days: [], time: '18:00', title: '', capacity: 8 }
  show(
    current ? 'Изменить занятие' : 'Новое занятие',
    `<form class="stack" id="edit">
 <label>Название занятия<input name="title" maxlength="80" placeholder="Например, Бачата" value="${esc(g.title)}" required></label>
 <fieldset><legend>Дни недели</legend>
 <div class="week">${week.map((d, i) => `<label><input type="checkbox" name="days" value="${i + 1}" ${g.days.includes(i + 1) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div>
 <button class="text-btn" type="button" id="all">Выбрать все дни</button></fieldset>
 <div class="pair"><label>Начало, мск<input type="time" max="23:00" name="time" required value="${g.time}"></label>
 <label>Длительность<input value="60 минут" disabled></label></div>
 <div class="pair format"><label>Формат<select name="mode">
 <option value="group">Групповой</option><option value="solo" ${g.capacity === 1 ? 'selected' : ''}>Индивидуальный</option>
 </select></label>
 <label>Мест<input name="capacity" type="number" min="2" max="50" value="${g.capacity}" required></label></div>
 ${errorMsg}<button class="btn primary big" type="submit">${current ? 'Сохранить изменения' : 'Добавить в расписание'}</button>
 </form>`,
  )
  const checks = [...document.querySelectorAll('#edit [name=days]')],
    capacity = $('#edit [name=capacity]'),
    mode = $('#edit [name=mode]')
  function allLabel() {
    $('#all').textContent = checks.every((c) => c.checked) ? 'Снять выделение' : 'Выбрать все дни'
  }
  checks.forEach((c) => (c.onchange = allLabel))
  $('#all').onclick = () => {
    const desired = !checks.every((c) => c.checked)
    checks.forEach((c) => (c.checked = desired))
    allLabel()
  }
  allLabel()
  let limit = g.capacity === 1 ? 8 : g.capacity
  mode.onchange = () => {
    if (mode.value === 'solo' && +capacity.value >= 2) limit = +capacity.value
    capacity.disabled = mode.value === 'solo'
    capacity.value = capacity.disabled ? 1 : limit
  }
  mode.onchange()
  send('#edit', (d) => {
    const days = checks.filter((i) => i.checked).map((i) => +i.value)
    if (!days.length) throw Error('Выберите хотя бы один день недели.')
    if (!d.title.trim()) throw Error('Введите название занятия.')
    save({ days, title: d.title.trim(), time: d.time, capacity: d.mode === 'solo' ? 1 : +d.capacity })
    close()
  })
}
function showLink(admin) {
  const area = $('#link')
  if (!admin.version) {
    area.innerHTML = ''
    return
  }
  const url = location.origin + '/c/' + encodeURIComponent(admin.slug)
  area.innerHTML = `<div class="publish">
 <div><strong>Ссылка для клиентов</strong><small>Скопируйте ссылку или откройте календарь в новой вкладке.</small></div>
 <div class="url"><input readonly aria-label="Ссылка на расписание" value="${esc(url)}">
 <button class="btn" id="copy" aria-label="Скопировать ссылку" title="Скопировать ссылку">${icon('copy')}</button>
 <a class="btn" target="_blank" rel="noopener" href="${esc(url)}">Открыть ${icon('external-link', 16)}</a></div></div>`
  $('#copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(url)
      toast('Ссылка скопирована')
    } catch {
      $('#link input').select()
      toast('Ссылка выделена. Скопируйте её вручную.')
    }
  }
  $('#link input').onclick = (e) => e.target.select()
}
function editor(admin) {
  const key = 'draft:' + admin.slug
  let draft
  try {
    draft = JSON.parse(sessionStorage.getItem(key))
  } catch {}
  let groups = grouped(admin.rules)
  let dirty = false
  let stale = draft && draft.version !== admin.version
  if (draft && !stale) {
    groups = draft.groups
    dirty = true
  }
  function update(list) {
    stale = false
    groups = grouped(expand(list))
    dirty = true
    try {
      sessionStorage.setItem(key, JSON.stringify({ version: admin.version, groups }))
    } catch {
      toast('Браузер не разрешил сохранить черновик. Опубликуйте его до перезагрузки.')
    }
    render()
  }
  function render() {
    const target = $('#editor')
    target.innerHTML = `${
      stale
        ? `<details class="stale"><summary>Есть черновик от версии ${draft.version}. Сейчас открыта версия ${admin.version}.</summary>
  <p>Проверьте старые изменения перед переносом в новое расписание.</p>
  ${draft.groups.map((g) => `<p>${esc(g.time)} · ${esc(g.title)} · ${esc(cap(g))} · ${esc(g.days.map((d) => week[d - 1]).join(', '))}</p>`).join('')}
  <button type="button" class="btn" id="keep">Загрузить старый черновик</button></details>`
        : ''
    }
  <div class="between heading"><div><h2>Занятия на неделю</h2>
   <p>Повторяются каждую неделю. Клиенты видят ближайшие 28 дней. Время московское.</p></div>
   <button id="add" class="btn ${groups.length ? '' : 'primary'}">${icon('plus')}Добавить занятие</button></div>
   ${
     groups.length
       ? `<div class="rows">${groups.map(row).join('')}</div>`
       : blank(
           'Добавьте первое занятие',
           'Выберите дни, время и количество мест. После публикации появится ссылка для клиентов.',
           '',
           'calendar-plus',
         )
   }
   <form id="publish">${errorMsg}<div class="between">
   <div>${dirty ? '<span class="tag draft">Черновик</span> <button type="button" id="reset" class="text-btn">Сбросить изменения</button>' : admin.version ? `<span class="tag active">Опубликовано · версия ${admin.version}</span>` : 'Расписание ещё не опубликовано'}</div>
   <button class="btn primary" type="submit" ${!dirty || !groups.length ? 'disabled' : ''}>Опубликовать </button></div>
   ${dirty && !groups.length ? '<p>Для публикации нужно хотя бы одно занятие.</p>' : ''}</form>`
    if ($('#keep')) $('#keep').onclick = () => update(draft.groups)
    function edit(index) {
      editRule(groups[index], (value) => {
        const others = groups.filter((_, i) => i !== index)
        const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3)
        const conflict = others.find(
          (g) => g.days.some((d) => value.days.includes(d)) && Math.abs(mins(g.time) - mins(value.time)) < 60,
        )
        if (conflict)
          throw Error(
            `Время пересекается с занятием «${conflict.title}» в ${conflict.time}. Выберите другое время или дни.`,
          )
        update([...others, value])
      })
    }
    $('#add').onclick = () => edit(-1)
    target.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => edit(+b.dataset.edit)))
    target.querySelectorAll('[data-delete]').forEach(
      (b) =>
        (b.onclick = () => {
          const index = +b.dataset.delete
          show(
            'Убрать занятие?',
            `<p>«${esc(groups[index].title)}» в ${groups[index].time} исчезнет из выбранных дней после публикации.</p>
    <div class="pair"><button data-close class="btn">Оставить</button><button id="remove" class="btn primary">Убрать</button></div>`,
          )
          $('#remove').onclick = () => {
            update(groups.filter((_, i) => i !== index))
            close()
          }
        }),
    )
    if ($('#reset'))
      $('#reset').onclick = () => {
        show(
          'Сбросить изменения?',
          `<p>Черновик будет удалён. Опубликованные занятия сохранятся.</p>
   <div class="pair"><button data-close class="btn">Назад</button><button class="btn primary" id="discard">Сбросить</button></div>`,
        )
        $('#discard').onclick = () => {
          try {
            sessionStorage.removeItem(key)
          } catch {}
          location.reload()
        }
      }
    send('#publish', async () => {
      target.inert = true
      try {
        await api('schedule', { slug: admin.slug, version: admin.version, rules: expand(groups) })
        try {
          sessionStorage.removeItem(key)
          sessionStorage.setItem('saved:' + admin.slug, '1')
        } catch {}
        location.replace('/studio')
      } finally {
        target.inert = false
      }
    })
  }
  render()
  if (stale) toast('Расписание обновилось в другом окне. Открыта опубликованная версия.')
  try {
    if (sessionStorage.getItem('saved:' + admin.slug)) {
      sessionStorage.removeItem('saved:' + admin.slug)
      toast('Расписание опубликовано. Ссылка готова.')
    }
  } catch {}
}

function record(b) {
  return `<article class="record"><div><b>${formatDate(b.date)}, ${b.time}</b><small>Запись №${b.id}</small></div>
  <div><strong>${esc(b.title)}</strong><small>${cap(b)}</small></div>
  <div>${full(b.client)}<small>${mobile(b.client)}</small></div>${status(b)}</article>`
}
function eventLog(e) {
  const date = new Date(e.createdAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })
  return `<details data-id="${e.id}"><summary><b>Запись №${e.bookingId}</b><span>booking.created</span>
 <span>${date} мск</span><span class="tag ${e.delivered ? 'active' : 'draft'}">${e.delivered ? 'Доставлено' : 'В очереди'}</span>${icon('chevron-down')}</summary>
 <p>Попыток доставки — ${e.attempts}</p><pre>${esc(JSON.stringify(e.payload, null, 2))}</pre></details>`
}
async function studio(admin) {
  let timer
  const activate = () => {
    clearInterval(timer)
    const target = renderStudio(admin)
    if (target) {
      target.refresh()
      timer = setInterval(target.refresh, 15000)
    }
  }
  window.addEventListener('hashchange', activate)
  activate()
}

function renderStudio(admin) {
  const tab = ['clients', 'hooks'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'plan'
  $('#main').innerHTML = `<div class="wrap studio">${who(admin, esc(admin.business || 'Кабинет студии'))}
 <div id="link"></div><div class="tabs">
 ${[
   ['plan', 'Расписание', 'calendar-days'],
   ['clients', 'Записи', 'users-round'],
   ['hooks', 'Webhook', 'webhook'],
 ]
   .map(([key, title, i]) => `<a href="#${key}" class="${key === tab ? 'sel' : ''}">${icon(i)}${title}</a>`)
   .join('')}
 </div><section id="editor"></section></div>`
  logout('admin')
  showLink(admin)

  if (tab === 'plan') {
    editor(admin)
    return
  }
  const clients = tab === 'clients'
  $('#editor').innerHTML =
    `<div class="between heading"><div><h2>${clients ? 'Записи клиентов' : 'Журнал доставки'}</h2>
 <p>${clients ? 'Все занятия этого календаря. Время московское.' : 'После записи имитатор CRM получает событие booking.created. Раскройте событие, чтобы увидеть его содержимое.'}</p></div>
 <button id="reload" class="btn">${icon('refresh-cw', 16)}Обновить</button></div>
 <div id="logs"></div>`
  const logs = $('#logs'),
    panel = $('#editor')
  let last = ''
  async function refresh() {
    if (document.hidden || !logs.isConnected) return
    const data = await api('dashboard')
    if (!logs.isConnected || last === JSON.stringify(data)) return
    const { bookings, events } = data
    if (bookings.some((b) => b.admin.slug !== admin.slug)) {
      location.reload()
      return
    }
    last = JSON.stringify(data)
    const open = [...document.querySelectorAll('details[open]')].map((e) => e.dataset.id)
    logs.innerHTML = clients
      ? bookings.length
        ? `<div class="rows">${bookings.map(record).join('')}</div>`
        : blank(
            'Записей пока нет',
            'Откройте ссылку для клиентов и запишитесь на занятие.',
            '',
            'users-round',
          )
      : events.length
        ? `<div class="rows">${events.map(eventLog).join('')}</div>`
        : blank(
            'Событий пока нет',
            'Здесь появится подтверждение доставки после первой записи.',
            '',
            'webhook',
          )
    open.forEach((id) => {
      const el = $(`details[data-id="${id}"]`)
      if (el) el.open = true
    })
  }
  const sync = () => handle(panel, refresh)
  $('#reload').onclick = sync
  return { refresh: sync }
}
