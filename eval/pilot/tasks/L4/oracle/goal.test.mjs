// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRow } from '../src/csv.mjs'

test('exemplo do pedido', () => {
  assert.deepEqual(parseRow('a,"b, c","d ""e"""'), ['a', 'b, c', 'd "e"'])
})

test('campo vazio entre aspas', () => {
  assert.deepEqual(parseRow('"",x'), ['', 'x'])
})

test('espaços em volta das aspas', () => {
  assert.deepEqual(parseRow('  "x y"  ,z'), ['x y', 'z'])
})
