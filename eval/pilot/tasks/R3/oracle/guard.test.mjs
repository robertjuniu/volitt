// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBusinessDay } from '../src/calendar.mjs'

test('domingo', () => {
  assert.equal(isBusinessDay('2027-03-28'), false)
})

test('feriado fixo da lista', () => {
  assert.equal(isBusinessDay('2027-04-21', ['2027-04-21']), false)
})
