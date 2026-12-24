// © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const bundle = await build({
  entryPoints: ['onreza/server.mjs'],
  bundle: true,
  loader: { '.sql': 'text' },
  write: false,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  charset: 'utf8',
  external: ['pg-native'],
})
const contents = bundle.outputFiles[0].contents
await mkdir('release/.onreza', { recursive: true })
await writeFile('release/index.cjs', contents)
const manifest = {
  version: 2,
  layers: [
    {
      name: 'server',
      target: 'COMPUTE',
      directory: '.',
      entry: 'index.cjs',
      runtime: {
        network: {
          schemaVersion: 'COMPUTE_NETWORK_V1',
          exposure: 'PUBLIC',
          ports: [{ name: 'http', protocol: 'http', port: 3000, binding: 'primary' }],
          readiness: { protocol: 'http', port: 'http', path: '/healthz' },
          allowFrom: [],
        },
      },
    },
  ],
  routes: [{ pattern: '^/.*$', layer: 'server', priority: 0 }],
}
await writeFile('release/.onreza/manifest.json', JSON.stringify(manifest, null, 2) + '\n')
console.log('Node SHA-256', createHash('sha256').update(contents).digest('hex'))
