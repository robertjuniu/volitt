// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../src/i18n.mjs'

test('singular em português', () => {
  assert.equal(t('pt-BR', 'items', { n: 1 }), '1 item')
  assert.equal(t('pt-BR', 'files', { n: 1 }), '1 arquivo')
})

test('zero é plural', () => {
  assert.equal(t('pt-BR', 'items', { n: 0 }), '0 itens')
  assert.equal(t('en', 'items', { n: 0 }), '0 items')
})

test('singular em inglês', () => {
  assert.equal(t('en', 'items', { n: 1 }), '1 item')
})
