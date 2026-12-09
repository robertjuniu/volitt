// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration } from '../src/duration.mjs'

test('h, m e s juntos', () => {
  assert.equal(parseDuration('1h2m3s'), 3_723_000)
})

test('minutos e segundos', () => {
  assert.equal(parseDuration('2m5s'), 125_000)
})

test('unidade desconhecida continua inválida', () => {
  assert.throws(() => parseDuration('5x'))
})
