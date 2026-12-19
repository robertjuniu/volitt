// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRow } from '../src/csv.mjs'

test('vírgula no fim', () => {
  assert.deepEqual(parseRow('a,'), ['a', ''])
})

test('linha vazia', () => {
  assert.deepEqual(parseRow(''), [''])
})

test('campos vazios no meio', () => {
  assert.deepEqual(parseRow('a,,b'), ['a', '', 'b'])
})
