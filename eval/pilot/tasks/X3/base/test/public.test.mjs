import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.mjs'
import { bindView } from '../src/view.mjs'

test('view mostra itens adicionados e removidos', () => {
  const s = new Store()
  const v = bindView(s)
  s.add('a', 'Alfa')
  s.add('b', 'Beta')
  s.remove('a')
  assert.deepEqual(v.rows(), ['Beta'])
})
