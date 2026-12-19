// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config.mjs'
import { projectConfig } from '../src/profile.mjs'

test('valores simples', () => {
  assert.equal(loadConfig({ retries: 5 }).retries, 5)
})

test('padrões sem usuário', () => {
  assert.deepEqual(loadConfig(), { ui: { theme: 'claro', lang: 'pt-BR', font: { size: 14, family: 'mono' } }, plugins: ['git'], retries: 2 })
})

test('projeto troca a lista', () => {
  assert.deepEqual(projectConfig({}, { plugins: [] }).plugins, [])
})
