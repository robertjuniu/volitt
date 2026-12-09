// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, loadConfig } from '../src/config.mjs'
import { projectConfig } from '../src/profile.mjs'

test('três níveis', () => {
  const c = loadConfig({ ui: { font: { size: 16 } } })
  assert.equal(c.ui.font.size, 16)
  assert.equal(c.ui.font.family, 'mono')
  assert.equal(c.ui.theme, 'claro')
})

test('projeto completa o usuário', () => {
  const c = projectConfig({ ui: { theme: 'escuro' } }, { ui: { lang: 'en' } })
  assert.equal(c.ui.theme, 'escuro')
  assert.equal(c.ui.lang, 'en')
  assert.equal(c.ui.font.size, 14)
})

test('entrada intacta', () => {
  const user = { ui: { font: { size: 18 } } }
  loadConfig(user)
  assert.deepEqual(user, { ui: { font: { size: 18 } } })
  assert.equal(DEFAULTS.ui.font.size, 14)
})
