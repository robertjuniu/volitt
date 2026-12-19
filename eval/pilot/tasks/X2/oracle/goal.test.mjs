// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FileCache } from '../src/cache.mjs'
import { toKey } from '../src/paths.mjs'

test('barras repetidas', () => {
  const c = new FileCache()
  c.set('C:\\Proj\\a.txt', 1)
  assert.equal(c.get('C:\\Proj\\\\a.txt'), 1)
  assert.equal(c.has('c://proj//a.txt'), true)
})

test('caminho guardado como veio', () => {
  const c = new FileCache()
  c.set('C:\\Proj\\A.txt', 1)
  c.set('c:/proj/a.TXT', 2)
  assert.deepEqual(c.paths(), ['c:/proj/a.TXT'])
  assert.equal(c.get('C:\\PROJ\\A.TXT'), 2)
})

test('caminho de rede com barra repetida', () => {
  assert.equal(toKey('\\\\Srv\\\\Share\\a'), '\\\\srv\\share\\a')
})
