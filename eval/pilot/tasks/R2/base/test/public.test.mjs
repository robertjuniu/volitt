import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toExport } from '../src/export.mjs'

test('campos principais', () => {
  const e = toExport({ id: 1, name: 'Ana', email: 'ana@example.com' })
  assert.equal(e.id, 1)
  assert.equal(e.name, 'Ana')
  assert.equal(e.email, 'ana@example.com')
})
