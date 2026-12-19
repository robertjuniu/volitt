// Autoria das falas depois de uma troca de agente (achado na demonstração do POST-018, preexistente): cada fala guarda o
// agente que estava no lado quando ela aconteceu (quem respondeu, ou a quem o usuário falou). O repasse da troca, o
// contexto compartilhado, o texto do resumo e o painel de atividade usam esse nome, e não o do agente que está no lado
// agora. Falas antigas, sem o registro, ficam com um rótulo neutro (item 4 da revalidação). Cobertura: o motor de verdade (send,
// runTeam) com a ponte simulada e as mesmas funções que o App usa ao trocar o agente (sideText, restartPane).
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { restartPane } from '../src/renderer/src/state.ts'
import { conversationText, sideText } from '../src/renderer/src/engine.ts'
import { activityFeed } from '../src/renderer/src/activity-feed.ts'
import { makeConv, makePane, makeProfile, makeState, msg } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
let reply = 'ok'
beforeEach(() => {
  resetApi(); reply = 'ok'
  respond('run', ((_req: any, onEvent: any) => { onEvent({ t: 'text', delta: reply }); return Promise.resolve({ ok: true, text: reply }) }) as any)
})

/** Uma troca de agente num lado, como o App faz (restartSide): o repasse sai do texto do lado. */
function switchTo(s: AppState, idx: 0 | 1, agentId: string) {
  const side = sideText(s, s.conversations[0], idx)
  return restartPane(s, 'c1', idx, { agentId, model: '', effort: '', mode: '' }, side.all ? { from: side.name, recent: side.recent } : undefined).state
}
/** O Codex (lado A) responde de verdade pelo motor; depois o lado A troca para Gemini e para Antigravity. */
async function twoSwaps() {
  const m = mountEngine(makeState({ conversations: [makeConv({ panes: [makePane('codex'), makePane('claude')] })] }))
  reply = 'Criei soma.js; a função devolve a + b.'
  m.engine.send('c1', 0, 'Crie soma.js com uma função soma(a, b).')
  await tick(10)
  return switchTo(switchTo(m.state(), 0, 'gemini'), 0, 'agy')
}

describe('autoria das falas depois da troca de agente', () => {
  test('o motor grava em cada fala o agente do lado: a quem o usuário falou e quem respondeu', async () => {
    const m = mountEngine(makeState({ conversations: [makeConv({ panes: [makePane('codex'), makePane('claude')] })] }))
    reply = 'feito'
    m.engine.send('c1', 0, 'faça')
    await tick(10)
    const msgs = m.state().conversations[0].panes[0].messages
    assert.deepEqual(msgs.map((x) => [x.from, x.agent]), [['user', 'Codex'], ['agent', 'Codex']])
  })

  test('duas trocas: o repasse ao novo agente atribui a resposta a quem respondeu (Codex), não ao agente intermediário', async () => {
    const s = await twoSwaps()
    assert.match(s.conversations[0].panes[0].handoff!.recent, /^Usuário: Crie soma\.js/)
    const m = mountEngine(s)
    m.engine.send('c1', 0, 'Continue de onde parou.')
    await tick(10)
    const prompt = callsTo('run').at(-1)![0].prompt as string
    assert.match(prompt, /Codex: Criei soma\.js/)
    assert.doesNotMatch(prompt, /Gemini CLI: Criei/)
    assert.match(prompt, /no lugar de Gemini CLI/, 'quem saiu do lado continua sendo o agente que estava lá')
  })

  test('contexto compartilhado: o que foi dito do outro lado antes da troca dele leva o nome de quem estava lá', async () => {
    const m = mountEngine(makeState({ conversations: [makeConv({ panes: [makePane('codex'), makePane('claude')] })] }))
    reply = 'o bug está no sinal'
    m.engine.send('c1', 1, 'explique o bug')
    await tick(10)
    const m2 = mountEngine(switchTo(m.state(), 1, 'gemini'))
    m2.engine.send('c1', 0, 'corrija', { share: true })
    await tick(10)
    const prompt = callsTo('run').at(-1)![0].prompt as string
    assert.match(prompt, /Usuário para Claude CLI: explique o bug/)
    assert.match(prompt, /Claude CLI: o bug está no sinal/)
    assert.doesNotMatch(prompt, /Gemini CLI: o bug/)
    assert.match(prompt, /também fala com Gemini CLI/, 'o cabeçalho fala do agente que está no outro lado agora')
  })

  test('texto da conversa para o resumo da memória do projeto: cada fala com o seu agente', async () => {
    const s = await twoSwaps()
    const text = conversationText(s, s.conversations[0])
    assert.match(text, /Usuário para Codex: Crie soma\.js/)
    assert.match(text, /Codex: Criei soma\.js/)
    assert.doesNotMatch(text, /Antigravity: Criei/)
  })

  test('painel de atividade: o grupo de ferramentas de uma resposta antiga leva o nome de quem respondeu', () => {
    const tool = { k: 'tool' as const, id: 't1', title: 'Leu soma.js', status: 'done' as const }
    const s = makeState({ conversations: [makeConv({ panes: [makePane('gemini', [msg('agent', '', 2, { agent: 'Codex', parts: [tool] } as any)]), makePane('claude')] })] })
    const groups = activityFeed(s.conversations[0], s.agents).filter((e: any) => e.type === 'group') as any[]
    assert.deepEqual(groups.map((g) => g.name), ['Codex'])
  })

  test('Equipe sem revisora: o objetivo registrado no lado da coordenadora leva o agente daquele lado', async () => {
    respond('readAccess', () => Promise.resolve(undefined) as any)
    respond('gitSnapshot', () => Promise.resolve({ v: 1, ok: true, root: 'C:/p', head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 }) as any)
    const m = mountEngine(makeState({ profiles: [makeProfile({ maxRounds: 1 })], conversations: [makeConv({ profileId: 'p1', target: 'team' })] }))
    m.engine.runTeam('c1', 'somar')
    await tick(20)
    const goal = m.state().conversations[0].panes[0].messages.find((x) => x.from === 'user')!
    assert.deepEqual([goal.parts[0].k === 'text' && goal.parts[0].text, goal.agent], ['somar', 'Claude CLI'])
  })

  // Item 4 da revalidação: a regra anterior (fala antiga herda o agente que está no lado agora) atribuía ao agente atual
  // o que outro disse. Agora a fala sem registro fica com um rótulo neutro, e o histórico não é alterado.
  test('falas antigas, sem registro do agente, ficam com o rótulo neutro (nunca o agente que ocupa o lado hoje)', () => {
    const legacy = [msg('user', 'pedido antigo', 1), msg('agent', 'resposta antiga', 2)]
    const s = makeState({ conversations: [makeConv({ panes: [makePane('codex', legacy), makePane('claude')] })] })
    const side = sideText(s, s.conversations[0], 0)
    assert.equal(side.recent, 'Usuário: pedido antigo\n\nAgente (autor não registrado): resposta antiga')
    const text = conversationText(s, s.conversations[0])
    assert.match(text, /^Usuário: pedido antigo\n\nAgente \(autor não registrado\): resposta antiga$/)
    assert.doesNotMatch(text, /Codex/)
    assert.deepEqual(s.conversations[0].panes[0].messages.map((x) => x.agent), [undefined, undefined], 'o histórico fica como está')
  })
})
