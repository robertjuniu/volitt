// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration } from '../src/duration.mjs'

test('só minutos', () => {
  assert.equal(parseDuration('90m'), 5_400_000)
})

test('vazio é inválido', () => {
  assert.throws(() => parseDuration(''))
})

test('sinal é inválido', () => {
  assert.throws(() => parseDuration('1h-2m'))
})
