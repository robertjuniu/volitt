// POST-018 (auditoria pós-implementação): o resumo de uma troca de agente que chega atrasado não pode ir para o repasse
// da troca seguinte, e uma sessão nova só de revisão não leva o repasse do painel. Cobertura: as mesmas funções que o
// App usa ao trocar o agente de um lado (restartPane, withSideSummary) e o motor de verdade (send) com a ponte simulada.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { restartPane, withSideSummary } from '../src/renderer/src/state.ts'
import { sideText } from '../src/renderer/src/engine.ts'
import { makeConv, makePane, makeState, msg } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
beforeEach(() => { resetApi(); respond('run', () => Promise.resolve({ ok: true, text: 'ok' }) as any) })

const start = (): AppState => makeState({ conversations: [makeConv({ panes: [
  makePane('claude', [msg('user', 'faça a soma', 1), msg('agent', 'fiz a soma com BigInt', 2)]), makePane('codex')
] })] })
/** Uma troca de agente no lado A, como o App faz: o repasse sai do texto do lado e ganha um id. */
function switchTo(s: AppState, agentId: string) {
  const side = sideText(s, s.conversations[0], 0)
  const r = restartPane(s, 'c1', 0, { agentId, model: '', effort: '', mode: '' }, side.all ? { from: side.name, recent: side.recent } : undefined)
  return { state: r.state, id: r.handoffId! }
}

describe('POST-018: resumo da troca', () => {
  test('J3: duas trocas seguidas e os resumos chegam em ordem inversa; só o da troca atual fica', async () => {
    let s = start()
    const first = switchTo(s, 'gemini'); s = first.state
    const second = switchTo(s, 'agy'); s = second.state
    s = withSideSummary(s, 'c1', 0, second.id, 'resumo da segunda troca')
    s = withSideSummary(s, 'c1', 0, first.id, 'resumo da primeira troca (atrasado)')
    const pane = s.conversations[0].panes[0]
    assert.equal(pane.agentId, 'agy')
    assert.equal(pane.handoff?.summary, 'resumo da segunda troca')
    const m = mountEngine(s)
    m.engine.send('c1', 0, 'continue')
    await tick(10)
    const prompt = callsTo('run')[0][0].prompt as string
    assert.match(prompt, /resumo da segunda troca/)
    assert.doesNotMatch(prompt, /primeira troca/)
  })

  test('resumo atrasado de uma troca já substituída não preenche o repasse novo que ainda não tem resumo', () => {
    let s = start()
    const first = switchTo(s, 'gemini'); s = first.state
    s = switchTo(s, 'agy').state
    s = withSideSummary(s, 'c1', 0, first.id, 'resumo velho')
    assert.equal(s.conversations[0].panes[0].handoff?.summary, undefined)
  })

  test('sessão nova só de revisão (fresh) não leva o repasse do painel, que fica para a próxima mensagem do painel', async () => {
    let s = start()
    const sw = switchTo(s, 'gemini'); s = withSideSummary(sw.state, 'c1', 0, sw.id, 'histórico do painel anterior')
    const m = mountEngine(s)
    m.engine.send('c1', 0, 'revise isto', { fresh: true, from: 'peer', peer: 'Codex' })
    await tick(10)
    assert.doesNotMatch(callsTo('run')[0][0].prompt, /histórico do painel anterior/)
    assert.equal(m.state().conversations[0].panes[0].handoff?.summary, 'histórico do painel anterior', 'o repasse continua no painel')
    m.engine.send('c1', 0, 'continue')
    await tick(10)
    assert.match(callsTo('run')[1][0].prompt, /histórico do painel anterior/, 'controle: a próxima mensagem do painel leva o repasse')
  })
})
