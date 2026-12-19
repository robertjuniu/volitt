import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration } from '../src/duration.mjs'

test('horas e minutos', () => {
  assert.equal(parseDuration('1h30m'), 5_400_000)
})

test('segundos', () => {
  assert.equal(parseDuration('45s'), 45_000)
})

test('texto inválido', () => {
  assert.throws(() => parseDuration('abc'))
})
