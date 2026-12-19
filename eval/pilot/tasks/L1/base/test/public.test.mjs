import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slug.mjs'

test('título simples', () => {
  assert.equal(slugify('Hello World'), 'hello-world')
})

test('acentos viram letras sem acento', () => {
  assert.equal(slugify('Ação Rápida'), 'acao-rapida')
})
