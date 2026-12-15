// POST-020 (auditoria pós-implementação): o main resolve agente, conexão e destino pelo cadastro que mantém, não pelo
// objeto que vem em cada pedido. Pedido com id sem cadastro, definição diferente da cadastrada ou destino que não é o
// do lado da conversa é recusado antes de qualquer efeito. Cobertura: resolução pura do main, regra do canal de
// cadastro e o pedido que o motor de verdade monta (ponte simulada). O canal real fica para a demonstração no Electron.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { guard } from '../src/main/ipc-guard.ts'
import { resolveRun, resolveTarget, routesOf, knownFolder } from '../src/shared/routes.ts'
import { appOrigin } from '../src/shared/url-policy.ts'
import type { AgentDef, Connection } from '../src/shared/types.ts'
import { makeConv, makePane, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const APP = appOrigin(undefined, 'file:///C:/fixtures/volitt/out/renderer/index.html')
const sender = { mainWindow: true, mainFrame: true, url: 'file:///C:/fixtures/volitt/out/renderer/index.html' }
const CUSTOM: AgentDef = { id: 'meu-cli', name: 'Meu CLI', kind: 'plain', command: 'node', args: ['C:/ferramentas/eco.mjs'] }
const SRV: Connection = { id: 'srv', name: 'Servidor', kind: 'ssh', host: 'h.example', user: 'u', auth: 'key' }
const state = () => {
  const s = makeState({ conversations: [makeConv({ path: 'C:/proj', panes: [makePane('claude'), { ...makePane('meu-cli'), cwd: 'C:/proj/wt' }] }),
    makeConv({ id: 'c2', connectionId: 'srv', path: '/home/u/app', panes: [makePane('codex'), makePane('claude')] })] })
  return { ...s, agents: [...s.agents, CUSTOM], connections: [...s.connections, SRV] }
}
beforeEach(() => { resetApi(); respond('run', () => Promise.resolve({ ok: true, text: 'ok' }) as any) })

describe('POST-020: o main resolve pelo cadastro', () => {
  const routes = routesOf(state())
  const local = state().connections.find((c) => c.id === 'local')!
  const claude = state().agents.find((a) => a.id === 'claude')!
  const req = { runId: 'r1', paneKey: 'c1:0', connection: local, agent: claude, cwd: 'C:/proj', prompt: 'oi' }

  test('pedido de execução inconsistente é recusado, com o motivo', () => {
    assert.deepEqual(resolveRun(routes, { ...req, agent: { ...claude, id: 'agente-sintetico-x' } }), { ok: false, reason: 'unknown_agent' })
    assert.deepEqual(resolveRun(routes, { ...req, connection: { ...SRV, id: 'ssh-removida' } }), { ok: false, reason: 'unknown_connection' })
    assert.deepEqual(resolveRun(routes, { ...req, agent: { ...claude, command: 'outro.exe' } }), { ok: false, reason: 'agent_changed' })
    assert.deepEqual(resolveRun(routes, { ...req, connection: { ...local, kind: 'ssh', host: 'outro' } as Connection }), { ok: false, reason: 'connection_changed' })
    assert.deepEqual(resolveRun(routes, { ...req, cwd: 'C:/outra-pasta' }), { ok: false, reason: 'destination_changed' })
    assert.deepEqual(resolveRun(routes, { ...req, paneKey: 'c1:1' }), { ok: false, reason: 'destination_changed' }, 'o lado B usa outro agente e outra pasta')
    assert.deepEqual(resolveRun(routes, { ...req, paneKey: 'conversa-inexistente:0' }), { ok: false, reason: 'unknown_conversation' })
  })

  test('descoberta e as demais operações com agente: id sem cadastro ou definição divergente são recusados', () => {
    assert.deepEqual(resolveTarget(routes, local, { ...claude, command: 'outro.exe' }), { ok: false, reason: 'agent_changed' })
    assert.deepEqual(resolveTarget(routes, { ...SRV, id: 'ssh-removida' }, claude), { ok: false, reason: 'unknown_connection' })
    assert.deepEqual(resolveTarget(routes, local, { ...CUSTOM, id: 'outro-cli' }), { ok: false, reason: 'unknown_agent' })
  })

  test('controle: caminhos legítimos, CLI personalizada e SSH cadastrados passam e usam o cadastro', () => {
    const r = resolveRun(routes, req)
    assert.equal(r.ok, true)
    const custom = resolveRun(routes, { ...req, paneKey: 'c1:1', agent: CUSTOM, cwd: 'C:/proj/wt' })
    assert.ok(custom.ok && custom.req.agent.command === 'node' && custom.req.agent.args[0] === 'C:/ferramentas/eco.mjs')
    assert.equal(resolveRun(routes, { ...req, paneKey: 'c2:0', connection: SRV, agent: state().agents.find((a) => a.id === 'codex')!, cwd: '/home/u/app' }).ok, true)
    assert.equal(resolveTarget(routes, local, CUSTOM).ok, true)
    assert.equal(resolveTarget(routes, SRV, claude).ok, true)
    assert.equal(knownFolder(routes, 'local', 'C:/proj/wt'), true)
    assert.equal(knownFolder(routes, 'srv', 'C:/proj'), false, 'a pasta é de outra conexão')
  })

  test('o canal de cadastro só aceita a forma do cadastro', () => {
    assert.deepEqual(guard('store:routes', sender, [routesOf(state())], APP), { ok: true })
    assert.equal(guard('store:routes', sender, [{ agents: 'x' }], APP).ok, false)
    assert.equal(guard('store:routes', sender, [{ ...routesOf(state()), convs: [{ id: 'c1' }] }], APP).ok, false)
    assert.equal(guard('store:routes', { ...sender, mainFrame: false }, [routesOf(state())], APP).ok, false)
  })

  test('o pedido que o motor monta passa no cadastro da mesma tela; depois de remover a conexão no cadastro, é recusado', async () => {
    const s = state()
    const m = mountEngine(s)
    m.engine.send('c1', 1, 'oi')
    await tick(10)
    const sent = callsTo('run')[0][0]
    assert.equal(resolveRun(routesOf(s), sent).ok, true)
    const sem = routesOf({ ...s, connections: s.connections.filter((c) => c.id !== 'local') })
    assert.deepEqual(resolveRun(sem, sent), { ok: false, reason: 'unknown_connection' })
  })
})
