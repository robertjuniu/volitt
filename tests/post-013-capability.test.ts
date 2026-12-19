// POST-013 (auditoria pós-implementação): o catálogo de modelos e esforços vale para a conexão (e a versão da CLI) em
// que foi lido. Pelo motor de verdade (send) com a ponte simulada, e pela mesma atualização que o App faz ao terminar um
// diagnóstico (withDetection). Esperado: esforço só vai quando o catálogo desse destino o comprova para o modelo
// efetivo; o resto fica com o padrão da CLI (a flag não vai) e a escolha da pessoa continua salva no painel.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { withDetection } from '../src/renderer/src/state.ts'
import { makeConv, makePane, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
beforeEach(() => { resetApi(); respond('run', () => Promise.resolve({ ok: true, text: 'ok' }) as any) })

const VPS = { id: 'vps', kind: 'ssh' as const, name: 'VPS', host: '127.0.0.1', port: 1, user: 'u' }
const detected = (map: Record<string, string[]>, version = '1.0') => ({ agentId: 'codex', found: true, version, models: Object.keys(map).map((id) => ({ id, label: id })), efforts: { slug: false, map } })
/** Envia uma mensagem pelo painel do Codex numa conversa da conexão dada e devolve o esforço que chegou à ponte. */
async function sent(s: AppState, connectionId: string, model: string, effort: string) {
  s.conversations = [makeConv({ connectionId, panes: [makePane('claude'), makePane('codex', [], { model, effort })] })]
  const m = mountEngine(s)
  m.engine.send('c1', 1, 'oi')
  await tick(10)
  const req = callsTo('run').at(-1)![0]
  return { effort: req.effort as string | undefined, model: req.model as string | undefined, pane: m.state().conversations[0].panes[1] }
}
const base = () => makeState({ connections: [makeState().connections[0], VPS] })

describe('POST-013: capacidade por destino', () => {
  test('F2: modelo fora do catálogo desta conexão (que só anuncia low) não recebe esforço; a escolha fica salva', async () => {
    const s = withDetection(base(), 'local', 'codex', detected({ 'gpt-6-luna': ['low'] }))
    const r = await sent(s, 'local', 'gpt-6-sol', 'high')
    assert.equal(r.effort, undefined)
    assert.equal(r.pane.effort, 'high', 'a escolha da pessoa não é apagada')
  })

  test('mesmo agentId em dois destinos com catálogos diferentes: cada conversa usa o do seu destino', async () => {
    let s = withDetection(base(), 'local', 'codex', detected({ 'gpt-6-sol': ['low', 'high'] }))
    s = withDetection(s, 'vps', 'codex', detected({ 'gpt-6-sol': ['low'] }, '0.9'))
    assert.equal((await sent(structuredClone(s), 'local', 'gpt-6-sol', 'high')).effort, 'high', 'o diagnóstico do SSH não apaga o local')
    assert.equal((await sent(structuredClone(s), 'vps', 'gpt-6-sol', 'high')).effort, undefined, 'no SSH o modelo só anuncia low')
    assert.equal((await sent(structuredClone(s), 'vps', 'gpt-6-sol', 'low')).effort, 'low')
  })

  test('destino sem diagnóstico próprio não herda o catálogo de outro', async () => {
    const s = withDetection(base(), 'local', 'codex', detected({ 'gpt-6-sol': ['low', 'high'] }))
    assert.equal((await sent(s, 'vps', 'gpt-6-sol', 'high')).effort, undefined)
  })

  test('novo diagnóstico sem catálogo (CLI atualizada) invalida o catálogo detectado antes nesta conexão', async () => {
    let s = withDetection(base(), 'local', 'codex', detected({ 'gpt-7-nova': ['low', 'high'] }))
    s = withDetection(s, 'local', 'codex', { agentId: 'codex', found: true, version: '2.0', models: [{ id: 'gpt-7-nova', label: 'x' }] })
    assert.equal(s.modelEfforts.codex?.map['gpt-7-nova'], undefined, 'o catálogo da versão anterior não fica')
    assert.equal((await sent(s, 'local', 'gpt-7-nova', 'high')).effort, undefined)
  })

  test('modelo padrão da CLI: o esforço vai só se todos os modelos do catálogo o oferecem', async () => {
    const s = withDetection(base(), 'local', 'codex', detected({ 'gpt-6-sol': ['low', 'high', 'ultra'], 'gpt-6-luna': ['low', 'high'] }))
    assert.equal((await sent(structuredClone(s), 'local', '', 'high')).effort, 'high')
    assert.equal((await sent(structuredClone(s), 'local', '', 'ultra')).effort, undefined)
  })

  test('controles: escolha suportada no catálogo vai; CLI sem catálogo (Claude) segue a tabela da família; Gemini não recebe esforço', async () => {
    const s = withDetection(base(), 'local', 'codex', detected({ 'gpt-6-sol': ['low', 'high'] }))
    assert.equal((await sent(structuredClone(s), 'local', 'gpt-6-sol', 'high')).effort, 'high')
    const c = base()
    c.conversations = [makeConv({ connectionId: 'vps', panes: [makePane('claude', [], { effort: 'high' }), makePane('gemini', [], { effort: 'high' })] })]
    const m = mountEngine(c)
    m.engine.send('c1', 0, 'a'); m.engine.send('c1', 1, 'b'); await tick(10)
    assert.deepEqual(callsTo('run').slice(-2).map(([r]) => [r.paneKey, r.effort]), [['c1:0', 'high'], ['c1:1', undefined]])
  })
})
