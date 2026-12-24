// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { api } from './api.js'
import assets from 'embedded-files'
const policy = {
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
}
function reject(status, error) {
  return Response.json({ error }, { status })
}

async function route(request, env, ctx) {
  const { pathname, origin } = new URL(request.url)
  const { method, headers } = request
  if (pathname.startsWith('/api/')) {
    if (!['GET', 'POST'].includes(method)) return reject(405, 'Метод недоступен.')
    if (method === 'POST') {
      if (
        (headers.get('Origin') && headers.get('Origin') !== origin) ||
        headers.get('Sec-Fetch-Site') === 'cross-site'
      )
        return reject(403, 'Откройте форму на сайте студии.')
      if (headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return reject(415, 'Ожидается запрос в формате JSON.')
      const limit = 65536
      if (Number(headers.get('Content-Length')) > limit) return reject(413, 'Слишком большой объём данных.')
      const reader = request.body?.getReader(),
        chunks = []
      let size = 0
      if (!reader) return reject(400, 'Пустой запрос.')
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
          reader.cancel()
          return reject(413, 'Слишком большой объём данных.')
        }
        chunks.push(value)
      }
      request = new Request(request.url, { method, headers, body: new Blob(chunks) })
    }
    return api(request, env, ctx)
  }
  if (!['GET', 'HEAD'].includes(method)) return reject(405, 'Метод недоступен.')
  if (pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /')
  const path = /^\/(?:my|studio|c\/[a-z0-9_-]+)?$/i.test(pathname) ? '/assets/index.html' : pathname
  if (!Object.hasOwn(assets, path)) return new Response('Страница не найдена', { status: 404 })
  const [type, encoded] = assets[path]
  const content = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  if (type.startsWith('text/html')) {
    // The edge also reads this per-response nonce for its visitor checks.
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))))
    const html = new TextDecoder()
      .decode(content)
      .replace('<script type="module"', `<script nonce="${nonce}" type="module"`)
    const csp = policy['Content-Security-Policy'] + `; script-src 'self' 'nonce-${nonce}'`
    return new Response(method === 'HEAD' ? null : html, {
      headers: { 'Content-Type': type, 'Content-Security-Policy': csp },
    })
  }
  return new Response(method === 'HEAD' ? null : content, { headers: { 'Content-Type': type } })
}
const worker = {
  async fetch(req, env, ctx) {
    let res
    try {
      res = await route(req, env, ctx)
    } catch (e) {
      console.error('Request failed', e.name, e.message?.slice(0, 160))
      res = reject(500, 'Ошибка сервиса. Попробуйте ещё раз.')
    }
    for (const [name, value] of Object.entries(policy))
      if (!res.headers.has(name)) res.headers.set(name, value)
    if (/\/assets\/.+\.(webp|woff2)$/.test(new URL(req.url).pathname))
      res.headers.set('Cache-Control', 'public, max-age=3600')
    return res
  },
}
export default worker
