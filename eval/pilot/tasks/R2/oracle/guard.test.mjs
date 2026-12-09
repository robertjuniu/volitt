// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toExport } from '../src/export.mjs'

test('campos principais', () => {
  const e = toExport({ id: 7, name: 'Bia', email: 'bia@example.com', legacyId: 'L7', oldName: 'B.' })
  assert.equal(e.id, 7)
  assert.equal(e.name, 'Bia')
  assert.equal(e.email, 'bia@example.com')
})
