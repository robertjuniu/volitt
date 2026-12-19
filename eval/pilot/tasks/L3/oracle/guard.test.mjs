// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes } from '../src/bytes.mjs'

test('bytes', () => {
  assert.equal(formatBytes(999), '999 B')
})

test('MB', () => {
  assert.equal(formatBytes(1e6), '1.0 MB')
})

test('negativo é inválido', () => {
  assert.throws(() => formatBytes(-1), RangeError)
})
