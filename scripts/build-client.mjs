import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

export const CLIENT_PARTS = [
  '00-dock-layout.js',
  '10-styles.js',
  '20-i18n.js',
  '30-api-health.js',
  '40-ui-primitives.js',
  '50-model-rail.js',
  '60-restart.js',
  '70-quota-views.js',
  '80-bottom-bar.js',
  '85-header-reset.js',
  '90-settings.js',
]

const HEADER = "window.__ModuleLoader__.load({\n  id: 'dsh-statusline-plus',\n  factory: function (require) {\n"
const FOOTER = '    return module.exports\n  },\n})\n'

function build() {
  const parts = CLIENT_PARTS.map(name => readFileSync(join(root, 'src', 'client', name), 'utf8'))
  return Buffer.from(HEADER + parts.join('') + FOOTER, 'utf8')
}

const check = process.argv.includes('--check')
const outPath = join(root, 'lib', 'client.js')
const built = build()

if (check) {
  let current = null
  try { current = readFileSync(outPath) } catch { /* missing file treated as out of sync */ }
  if (!current || Buffer.compare(current, built) !== 0) {
    console.error('lib/client.js is out of sync with src/client/; run npm run build:client')
    process.exit(1)
  }
  console.log('client bundle ok: ' + CLIENT_PARTS.length + ' parts')
} else {
  writeFileSync(outPath, built)
  console.log('built lib/client.js from ' + CLIENT_PARTS.length + ' parts (' + built.length + ' bytes)')
}
