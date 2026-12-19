// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slug.mjs'

test('cedilha e til', () => {
  assert.equal(slugify('Coração e Pão'), 'coracao-e-pao')
})

test('maiúsculas acentuadas', () => {
  assert.equal(slugify('ÁGUA ÉPICA ÔNIBUS'), 'agua-epica-onibus')
})

test('trema e crase', () => {
  assert.equal(slugify('Pinguim à Noite Über'), 'pinguim-a-noite-uber')
})
