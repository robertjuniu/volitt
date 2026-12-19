// Auxiliares de título e resumo (src/main/exec.ts, E4 · T18): só as CLIs que a conversa já usa, nesta máquina.
// Escolha pura a partir dos caminhos já resolvidos; nenhuma CLI é chamada aqui.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { pickHelpers } from '../src/main/exec.ts'

const paths = { claude: 'C:/bin/claude.exe', codex: 'C:/bin/codex.exe', agy: 'C:/bin/agy.exe', gemini: 'C:/npm/gemini.cmd' }

describe('auxiliar do mesmo provedor', () => {
  test('na ordem fixa, só os permitidos e encontrados', () => {
    assert.deepEqual(pickHelpers(['gemini', 'claude'], paths).map((h) => h.cmd), ['claude', 'gemini'])
    assert.deepEqual(pickHelpers(['codex'], { ...paths, codex: null }), [])
  })

  test('lista vazia: nenhum auxiliar (o app usa o texto local)', () => {
    assert.deepEqual(pickHelpers([], paths), [])
  })

  test('agy por .cmd ou .bat: o texto iria como argumento por um shell; fica de fora', () => {
    assert.deepEqual(pickHelpers(['agy'], { ...paths, agy: 'C:/npm/agy.cmd' }), [])
    assert.deepEqual(pickHelpers(['agy'], { ...paths, agy: 'C:/npm/AGY.BAT' }), [])
    assert.deepEqual(pickHelpers(['agy'], paths).map((h) => h.path), ['C:/bin/agy.exe'])
  })

  // POST-012: a escolha pura aceita sem lista, mas askCheap sempre passa uma (a sugestão passa só o destino escolhido).
  test('sem lista: todas (só na escolha pura; nenhum pedido usa mais isso)', () => {
    assert.deepEqual(pickHelpers(undefined, paths).map((h) => h.cmd), ['claude', 'codex', 'agy', 'gemini'])
  })
})
