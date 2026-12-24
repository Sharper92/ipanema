// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { build, transform } from 'esbuild'
import { mkdir, readFile, writeFile, readdir, cp } from 'node:fs/promises'
import { createHash } from 'node:crypto'
const files = {}
const types = {
  webp: 'image/webp',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  html: 'text/html; charset=utf-8',
}
for (const name of (await readdir('web')).sort()) {
  if (name === 'icons.svg') continue
  const ext = name.split('.').pop()
  if (!types[ext]) throw Error('Unknown file ' + name)
  let bytes = await readFile('web/' + name)
  if (name === 'index.html') {
    // All icons are available before interaction, even during fast navigation.
    const sprite = (await readFile('web/icons.svg', 'utf8'))
      .replace('<svg ', '<svg aria-hidden="true" width="0" height="0" class="icons" ')
      .replaceAll('<symbol id="', '<symbol id="icon-')
    bytes = Buffer.from(bytes.toString().replace('<body>', '<body>' + sprite))
  }
  if (['css', 'js'].includes(ext)) {
    const { code } = await transform(bytes, { minify: true, charset: 'utf8', loader: ext, target: 'es2022' })
    bytes = Buffer.from(code)
  }
  files['/assets/' + name] = [types[ext], bytes.toString('base64')]
}
await mkdir('dist/server', { recursive: true })
await mkdir('dist/.openai', { recursive: true })
await cp('.openai/hosting.json', 'dist/.openai/hosting.json')
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true })
const result = await build({
  entryPoints: ['worker.js'],
  write: false,
  bundle: true,
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  charset: 'utf8',
  plugins: [
    {
      name: 'embed',
      setup(b) {
        b.onResolve({ filter: /^embedded-files$/ }, () => ({ path: 'assets', namespace: 'assets' }))
        b.onLoad({ filter: /.*/, namespace: 'assets' }, () => ({
          contents: 'export default ' + JSON.stringify(files),
        }))
      },
    },
  ],
})
const out = result.outputFiles[0].contents
await writeFile('dist/server/index.js', out)
console.log('Worker SHA-256', createHash('sha256').update(out).digest('hex'))
