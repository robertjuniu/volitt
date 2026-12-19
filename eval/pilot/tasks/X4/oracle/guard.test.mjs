// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../src/i18n.mjs'

test('sem {n}', () => {
  assert.equal(t('en', 'title'), 'Volitt')
})

test('volta ao português', () => {
  assert.equal(t('en', 'only_pt'), 'Só em português')
})

test('chave desconhecida', () => {
  assert.equal(t('pt-BR', 'nada'), 'nada')
})

test('outras variáveis', () => {
  assert.equal(t('en', 'hello', { name: 'Ana' }), 'Hello, Ana')
})
