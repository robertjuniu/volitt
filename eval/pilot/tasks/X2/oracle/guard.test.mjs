// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FileCache } from '../src/cache.mjs'
import { toKey } from '../src/paths.mjs'

test('rede continua com duas barras', () => {
  assert.ok(toKey('\\\\srv\\share\\x').startsWith('\\\\'))
})

test('apaga a barra do fim', () => {
  assert.equal(toKey('C:\\a\\'), 'c:\\a')
})

test('caminhos diferentes não se misturam', () => {
  const c = new FileCache()
  c.set('C:\\a.txt', 1)
  assert.equal(c.get('C:\\b.txt'), undefined)
})
