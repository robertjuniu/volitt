import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBusinessDay } from '../src/calendar.mjs'

test('sábado', () => {
  assert.equal(isBusinessDay('2027-03-27'), false)
})

test('quarta-feira comum', () => {
  assert.equal(isBusinessDay('2027-03-24'), true)
})
