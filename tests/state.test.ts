// Caracteriza os helpers de estado da interface (funções puras de state.ts, sem React).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_AGENTS, mapConv, mapMsg, mapPane, newConversation, paneCfg } from '../src/renderer/src/state.ts'
import { makeConv, makePane, makeProfile, makeState, msg } from './support/builders.ts'

describe('DEFAULT_AGENTS', () => {
  test('quatro CLIs embutidos, com comando e argumentos fixos', () => {
    assert.deepEqual(DEFAULT_AGENTS.map((a) => [a.id, a.name, a.kind, a.command, a.args, a.builtin]), [
      ['claude', 'Claude CLI', 'claude', 'claude', [], true],
      ['gemini', 'Gemini CLI', 'gemini', 'gemini', [], true],
      ['agy', 'Antigravity', 'acp', 'agy', ['acp'], true],
      ['codex', 'Codex', 'codex', 'codex', [], true]
    ])
  })
})

describe('paneCfg', () => {
  test('sem estado: modelo, esforço e modo vazios', () => {
    assert.deepEqual(paneCfg('claude'), { agentId: 'claude', model: '', effort: '', mode: '' })
  })

  test('usa a última escolha salva do agente, e só dele', () => {
    const s = makeState()
    s.settings.lastCfg = { codex: { model: 'gpt-6-sol', effort: 'high', mode: 'read-only' } }
    assert.deepEqual(paneCfg('codex', s), { agentId: 'codex', model: 'gpt-6-sol', effort: 'high', mode: 'read-only' })
    assert.deepEqual(paneCfg('claude', s), { agentId: 'claude', model: '', effort: '', mode: '' })
  })
})

describe('newConversation', () => {
  const a = paneCfg('claude'), b = paneCfg('codex')

  test('sem pasta: usa ~/Volitt/conversas/<id> e marca scratch', (t) => {
    t.mock.method(Date, 'now', () => 1234)
    const c = newConversation({ connectionId: 'local', path: '', a, b })
    assert.equal(c.path, `~/Volitt/conversas/${c.id}`)
    assert.equal(c.scratch, true)
    assert.deepEqual({ ...c, id: 'x', path: 'x' }, {
      id: 'x', title: 'Nova conversa', connectionId: 'local', path: 'x', scratch: true, profileId: undefined,
      createdAt: 1234, updatedAt: 1234, panes: [{ ...a, messages: [] }, { ...b, messages: [] }], coordinator: 1, target: 0
    })
  })

  test('com pasta: usa a pasta e não marca scratch', () => {
    const c = newConversation({ connectionId: 'vps', path: '/srv/app', a, b })
    assert.deepEqual([c.path, c.scratch, c.connectionId], ['/srv/app', undefined, 'vps'])
  })

  test('com projeto: guarda o profileId e usa o coordenador do projeto', () => {
    const c = newConversation({ connectionId: 'local', path: 'C:/p', a, b, profile: makeProfile({ id: 'p9', coordinator: 0 }) })
    assert.deepEqual([c.profileId, c.coordinator], ['p9', 0])
  })

  test('cada conversa tem id próprio e painéis que não compartilham a configuração recebida', () => {
    const c1 = newConversation({ connectionId: 'local', path: '', a, b })
    const c2 = newConversation({ connectionId: 'local', path: '', a, b })
    assert.notEqual(c1.id, c2.id)
    assert.notEqual(c1.panes[0], a)
    assert.notEqual(c1.panes[0].messages, c2.panes[0].messages)
  })
})

describe('mapConv, mapPane e mapMsg', () => {
  const state = () => makeState({ conversations: [makeConv({ id: 'c1' }), makeConv({ id: 'c2' })] })

  test('mapConv troca só a conversa do id, sem mudar o estado de entrada', () => {
    const s0 = state()
    const s1 = mapConv(s0, 'c2', (c) => ({ ...c, title: 'Nova' }))
    assert.notEqual(s1, s0)
    assert.equal(s1.conversations[0], s0.conversations[0])
    assert.equal(s1.conversations[1].title, 'Nova')
    assert.equal(s0.conversations[1].title, 'Conversa de teste')
  })

  test('mapConv com id inexistente devolve um estado novo com as mesmas conversas', () => {
    const s0 = state()
    const s1 = mapConv(s0, 'nenhuma', () => assert.fail('não deveria chamar'))
    assert.notEqual(s1, s0)
    assert.deepEqual(s1.conversations.map((c, i) => c === s0.conversations[i]), [true, true])
  })

  test('mapPane muda um painel e atualiza o updatedAt da conversa', (t) => {
    t.mock.method(Date, 'now', () => 5000)
    const s0 = state()
    const s1 = mapPane(s0, 'c1', 1, (p) => ({ ...p, model: 'gpt-6-sol' }))
    const [c0, c1] = [s0.conversations[0], s1.conversations[0]]
    assert.equal(c1.panes[1].model, 'gpt-6-sol')
    assert.equal(c1.panes[0], c0.panes[0])
    assert.equal(c1.updatedAt, 5000)
    assert.deepEqual([c0.panes[1].model, c0.updatedAt], ['', 0])
    assert.equal(s1.conversations[1], s0.conversations[1])
  })

  test('mapMsg muda só a mensagem do id', () => {
    const p = makePane('claude', [msg('user', 'a', 1), msg('agent', 'b', 2)])
    const p2 = mapMsg(p, p.messages[1].id, (m) => ({ ...m, status: 'error' }))
    assert.equal(p2.messages[0], p.messages[0])
    assert.deepEqual([p2.messages[1].status, p.messages[1].status], ['error', 'done'])
  })
})
