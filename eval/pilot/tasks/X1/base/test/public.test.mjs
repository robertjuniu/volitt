import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config.mjs'

test('tema do usuário mantém o idioma', () => {
  const c = loadConfig({ ui: { theme: 'escuro' } })
  assert.equal(c.ui.theme, 'escuro')
  assert.equal(c.ui.lang, 'pt-BR')
})

test('lista é substituída', () => {
  assert.deepEqual(loadConfig({ plugins: ['x'] }).plugins, ['x'])
})
