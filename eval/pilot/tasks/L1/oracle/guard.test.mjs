// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slug.mjs'

test('separadores repetidos e bordas', () => {
  assert.equal(slugify('  --Olha  isso--  '), 'olha-isso')
})

test('números', () => {
  assert.equal(slugify('Release 2.0 Final'), 'release-2-0-final')
})

test('só símbolos', () => {
  assert.equal(slugify('***'), '')
})
