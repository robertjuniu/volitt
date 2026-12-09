// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBusinessDay } from '../src/calendar.mjs'

const MOVEIS_2027 = ['2027-02-08', '2027-02-09', '2027-03-26', '2027-05-27']

test('móveis da lista não são úteis', () => {
  for (const d of MOVEIS_2027) assert.equal(isBusinessDay(d, MOVEIS_2027), false, d)
})

test('sem a lista, a função não inventa feriado', () => {
  assert.equal(isBusinessDay('2027-03-26', []), true)
})

test('quarta-feira de cinzas é útil', () => {
  assert.equal(isBusinessDay('2027-02-10', MOVEIS_2027), true)
})
