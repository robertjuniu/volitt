// POST-011 (auditoria pós-implementação): o contexto repassado ao outro lado é cortado no limite, mas a marca de
// entrega avançava por tudo. Pelo motor de verdade (send com share, como o App faz) e a ponte simulada (nenhuma CLI
// roda): o pedido que chega ao agente é o que se confere. Esperado: a fala da pessoa (o requisito) chega inteira; o que
// não couber é sinalizado no próprio texto, nunca marcado como visto em silêncio.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { shareContext } from '../src/renderer/src/engine.ts'
import { makeConv, makePane, makeProfile, makeState, msg } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
beforeEach(() => {
  resetApi()
  respond('run', () => Promise.resolve({ ok: true, text: 'ok' }) as any)
})

const REQ = 'REQUISITO: use vírgula como separador decimal em toda saída.'
const LONG = 'Resposta longa: ' + 'detalhe '.repeat(1200) + 'FIM-DA-RESPOSTA'
/** Lado A (Claude) recebeu o requisito e respondeu longo; o lado B (Codex) fala em seguida. */
const state = (extra: Partial<AppState> = {}): AppState => makeState({
  profiles: [makeProfile({ id: 'p1', name: 'Calc', memory: [{ convId: 'c2', title: 'Outra conversa', summary: 'decidiu usar BigInt', updatedAt: 5 }] }),
    makeProfile({ id: 'p2', name: 'Outro projeto', memory: [{ convId: 'c9', title: 'Alheia', summary: 'segredo de outro projeto', updatedAt: 5 }] })],
  conversations: [makeConv({ profileId: 'p1', panes: [
    makePane('claude', [msg('user', REQ, 10), msg('agent', LONG, 11, { doneAt: 12 })]),
    makePane('codex')
  ] })],
  ...extra
})
const prompts = () => callsTo('run').map(([r]) => r.prompt as string)

describe('POST-011: o que é marcado como entregue chega ao destinatário', () => {
  test('requisito curto antes de uma resposta longa: chega no primeiro envio; o corte da resposta é sinalizado', async () => {
    const m = mountEngine(state())
    m.engine.send('c1', 1, 'implemente a soma', { share: true })
    await tick(20)
    m.engine.send('c1', 1, 'e a subtração?', { share: true })
    await tick(20)
    const [first, second] = prompts()
    assert.ok(first.includes(REQ), 'o requisito está no material recebido')
    assert.match(first, /FIM-DA-RESPOSTA/, 'o fim da resposta continua lá')
    assert.match(first, /\[… \d+ caracteres omitidos desta resposta …\]/, 'o corte fica explícito')
    assert.ok(first.length < 9500, `o pedido continua limitado (${first.length})`)
    assert.match(first, /decidiu usar BigInt/, 'memória do mesmo projeto')
    assert.doesNotMatch(first + second, /segredo de outro projeto/, 'memória de outro projeto nunca entra')
    assert.doesNotMatch(second, /REQUISITO|decidiu usar BigInt/, 'o que já foi entregue não se repete')
    assert.equal(m.state().conversations[0].panes[1].peerSeenAt, 12)
  })

  test('muitas falas do outro lado: as da pessoa entram todas; respostas antigas que não cabem viram aviso com o tamanho', () => {
    // As falas gravadas pelo app levam o agente do lado (44af300); a fixture também.
    const A = { agent: 'Claude CLI' }
    const many = [msg('user', REQ, 1, A), ...Array.from({ length: 6 }, (_, i) => msg('agent', `R${i} ` + 'z'.repeat(2400), 2 + i, A)), msg('user', 'Segundo requisito: sem dependências.', 20, A)]
    const c = makeConv({ panes: [makePane('claude', many), makePane('codex')] })
    const out = shareContext(makeState(), c, 1)
    assert.ok(out.includes(REQ) && out.includes('Segundo requisito: sem dependências.'))
    assert.match(out, /Claude CLI: \[resposta omitida por tamanho: \d+ caracteres\]/)
    assert.match(out, /R5 /, 'a resposta mais recente entra')
    assert.ok(out.length < 9500)
    // Ordem da conversa preservada.
    assert.ok(out.indexOf(REQ) < out.indexOf('R5 ') && out.indexOf('R5 ') < out.indexOf('Segundo requisito'))
  })

  test('controle: resposta ainda em andamento não conta como vista e chega completa no envio seguinte', async () => {
    const s = state()
    s.conversations[0].panes[0].messages.push(msg('agent', 'parcial', 13, { status: 'streaming' }))
    const m = mountEngine(s)
    m.engine.send('c1', 1, 'um', { share: true })
    await tick(20)
    m.update((st) => ({ ...st, conversations: st.conversations.map((c) => ({ ...c, panes: [{ ...c.panes[0], messages: c.panes[0].messages.map((x) =>
      x.status === 'streaming' ? { ...x, status: 'done' as const, parts: [{ k: 'text' as const, text: 'parcial e completa' }], doneAt: 30 } : x) }, c.panes[1]] as typeof c.panes })) }))
    m.engine.send('c1', 1, 'dois', { share: true })
    await tick(20)
    assert.match(prompts()[1], /parcial e completa/, 'a versão terminada chega depois')
  })
})
