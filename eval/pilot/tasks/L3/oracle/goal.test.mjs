// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes } from '../src/bytes.mjs'

test('abaixo de 1 KiB fica em bytes', () => {
  assert.equal(formatBytes(1023, { binary: true }), '1023 B')
})

test('MiB exato', () => {
  assert.equal(formatBytes(1024 ** 2, { binary: true }), '1.0 MiB')
})

test('GiB', () => {
  assert.equal(formatBytes(5 * 1024 ** 3, { binary: true }), '5.0 GiB')
})
