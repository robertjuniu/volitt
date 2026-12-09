// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.mjs'
import { bindView } from '../src/view.mjs'

test('evento remove com id', () => {
  const s = new Store()
  const seen = []
  s.on('remove', (e) => seen.push(e))
  s.add('a', 'Alfa')
  s.remove('a')
  assert.deepEqual(seen, [{ id: 'a' }])
})

test('remover o que não existe não avisa', () => {
  const s = new Store()
  const seen = []
  s.on('remove', (e) => seen.push(e))
  s.remove('zzz')
  assert.deepEqual(seen, [])
})

test('ordem mantida e item de volta no fim', () => {
  const s = new Store()
  const v = bindView(s)
  s.add('a', 'A')
  s.add('b', 'B')
  s.add('c', 'C')
  s.remove('b')
  s.add('b', 'B2')
  assert.deepEqual(v.rows(), ['A', 'C', 'B2'])
})
