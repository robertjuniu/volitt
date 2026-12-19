import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatBytes } from '../src/bytes.mjs'

test('decimal', () => {
  assert.equal(formatBytes(1500), '1.5 kB')
})

test('binário', () => {
  assert.equal(formatBytes(1536, { binary: true }), '1.5 KiB')
})
