// CI e release (E7 · T28): o mesmo Node nos dois (um arquivo só), o release roda as mesmas conferências do CI,
// canal estável sem assinatura para antes de construir, o executável é assinado antes de empacotar e o que se publica
// é exatamente a pasta que passou pela porta de verificação. Cobertura: leitura dos arquivos; os workflows em si só
// rodam no GitHub (não executados aqui).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'

const root = join(import.meta.dirname, '..')
const read = (f: string) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n')
const ci = read('.github/workflows/ci.yml')
const rel = read('.github/workflows/release.yml')
const at = (needle: string) => { const i = rel.indexOf(needle); assert.ok(i >= 0, `release.yml sem: ${needle}`); return i }

describe('CI e release', () => {
  test('o mesmo Node, de .node-version, nos dois workflows', () => {
    const v = read('.node-version').trim()
    assert.match(v, /^26\.\d+\.\d+$/)
    for (const [name, y] of [['ci', ci], ['release', rel]]) {
      assert.match(y, /node-version-file: \.node-version/, name)
      assert.doesNotMatch(y, /node-version:\s*\d/, `${name}: versão solta`)
    }
    assert.equal(process.version, `v${v}`, 'a suíte local roda no Node homologado')
  })

  test('o release roda as conferências do CI antes de construir', () => {
    assert.ok(at('npm run typecheck') < at('npx electron-vite build'))
    assert.ok(at('npm test') < at('npx electron-vite build'))
  })

  test('canal estável sem assinatura para antes de instalar dependências; ensaio é pré-lançamento', () => {
    assert.ok(at('Stable channel requires signing') < at('npm ci'))
    assert.match(rel, /env\.CHANNEL == 'estavel' && env\.SIGNING != 'true'/)
    assert.match(rel, /CHANNEL: \$\{\{ contains\(github\.ref_name, '-'\) && 'ensaio' \|\| 'estavel' \}\}/)
    assert.match(rel, /prerelease: \$\{\{ env\.CHANNEL == 'ensaio' \}\}/)
    assert.match(rel, /draft: true/, 'publicar continua sendo decisão de uma pessoa')
  })

  test('o executável é assinado antes de virar pacote, e o instalador depois', () => {
    assert.ok(at('artifact-configuration-slug: app-executable') < at('--win squirrel --prepackaged dist/win-unpacked'))
    assert.ok(at('--win squirrel --prepackaged dist/win-unpacked') < at('artifact-configuration-slug: installer'))
  })

  test('a porta de verificação vem antes da publicação e publica a mesma pasta', () => {
    assert.ok(at('node --import ./tests/support/register.mts scripts/verify-release.ts dist/squirrel-windows') > at('Put signed installer in place'))
    assert.ok(at('node --import ./tests/support/register.mts scripts/verify-release.ts dist/squirrel-windows') < at('softprops/action-gh-release'))
    const files = rel.slice(at('files: |')).split('\n').slice(1).map((l) => l.trim()).filter(Boolean)
    assert.deepEqual(files, ['dist/squirrel-windows/Volitt-Setup-*.exe', 'dist/squirrel-windows/*.nupkg', 'dist/squirrel-windows/RELEASES'])
    assert.doesNotMatch(rel, /signed\/\*\.exe' \|\|/, 'não publica de duas pastas diferentes')
  })
})
