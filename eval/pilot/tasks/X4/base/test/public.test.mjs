import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../src/i18n.mjs'

test('plural', () => {
  assert.equal(t('pt-BR', 'items', { n: 2 }), '2 itens')
})

test('singular', () => {
  assert.equal(t('en', 'files', { n: 1 }), '1 file')
})
