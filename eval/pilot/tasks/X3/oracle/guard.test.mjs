// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.mjs'
import { bindView } from '../src/view.mjs'

test('ordem de chegada', () => {
  const s = new Store()
  const v = bindView(s)
  s.add('x', 'X')
  s.add('y', 'Y')
  assert.deepEqual(v.rows(), ['X', 'Y'])
})

test('cancelar inscrição', () => {
  const s = new Store()
  let n = 0
  const off = s.on('add', () => n++)
  s.add('a', 'A')
  off()
  s.add('b', 'B')
  assert.equal(n, 1)
})

test('tamanho', () => {
  const s = new Store()
  s.add('a', 'A')
  s.add('b', 'B')
  s.remove('a')
  assert.equal(s.size, 1)
})
