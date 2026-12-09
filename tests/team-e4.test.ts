// E4 no motor da Equipe (src/renderer/src/engine.ts): início duplicado e pasta ocupada (T15), resumos e auxiliares
// (T18), orçamento de chamadas e de tempo (T19) e o registro de cada chamada que vira o manifesto (T17).
// Cobertura: transporte simulado (api falso de tests/support/window.ts); nenhuma CLI real.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { LOCAL, type AppState } from '../src/renderer/src/state.ts'
import { taskDeadline } from '../src/shared/acceptance.ts'
import { buildManifest, parseManifest } from '../src/shared/manifest.ts'
import { makeConv, makePane, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; emit: (ev: any) => void; done: (text: string) => void; finish: (r: any) => void; fail: (r: any) => void; stop: () => void }
let pend: Pending[] = []
beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any, emit: any) => new Promise((res) => pend.push({ req, emit, done: (text) => res({ ok: true, text }), finish: (r) => res({ ok: true, text: '', ...r }), fail: (r) => res({ ok: false, text: '', ...r }), stop: () => res({ ok: false, text: '', stopped: true }) })) as any)
  respond('gitDiff', () => Promise.resolve({ ok: true, text: 'a.ts | 1 +\n\n', stat: 'a.ts | 1 +', paths: ['a.ts'] }))
})
const HANDOFF = '```handoff\n{"objetivo":"x","instrucoes":["fazer x"],"criterios":["x feito"]}\n```'
const REVIEW = (decision: string, findings = '[]') => '```review\n{"v":1,"decision":"' + decision + '","criteria":["c1"],"findings":' + findings + '}\n```'
const REVISE = REVIEW('revise', '[{"criterionId":"c1","artifactRef":"diff-r1","observation":"corrigir o zero"}]')
const SSH = { id: 'vps', kind: 'ssh', name: 'VPS', host: '10.0.0.9', user: 'u' } as any
const team = (over: any = {}, profile: any = {}, more: Partial<AppState> = {}) =>
  makeState({ connections: [LOCAL, SSH], profiles: [makeProfile(profile)], conversations: [makeConv({ profileId: 'p1', target: 'team', ...over })], ...more })
const taskOf = (s: AppState, id = 'c1') => (s.conversations.find((c) => c.id === id) as any)?.tasks?.at(-1)
const texts = (s: AppState, id: string) => s.conversations.find((c) => c.id === id)!.panes.flatMap((p) => p.messages.flatMap((m) => m.parts.map((x: any) => x.text ?? '')))

describe('T15: início duplicado e pasta ocupada', () => {
  test('dois inícios iguais: o mesmo ciclo, uma chamada', async () => {
    const { engine } = mountEngine(team())
    const a = engine.runTeam('c1', 'objetivo')
    const b = await engine.runTeam('c1', '  objetivo ')
    await tick()
    assert.equal(b.status, 'running')
    assert.equal(pend.length, 1)
    pend.shift()!.stop(); engine.stop('c1'); await a
  })

  test('outra conversa na mesma pasta: recusa antes de qualquer chamada, guarda o objetivo e explica', async () => {
    const st = team()
    st.conversations.push(makeConv({ id: 'c2', profileId: 'p1', target: 'team', path: 'C:\\projeto\\' }))
    const { engine, state } = mountEngine(st)
    engine.runTeam('c1', 'objetivo A'); await tick()
    const r = await engine.runTeam('c2', 'objetivo B')
    assert.equal(r.status, 'busy')
    assert.equal(r.taskId, taskOf(state(), 'c1').id, 'aponta o ciclo que ocupa a pasta')
    await tick(20)
    assert.equal(pend.filter((p) => p.req.paneKey.startsWith('c2')).length, 0)
    assert.ok(texts(state(), 'c2').includes('objetivo B'), 'o objetivo fica na conversa para reenviar')
    assert.ok(texts(state(), 'c2').some((x) => /Outra conversa já está rodando a Equipe nesta pasta/.test(x)))
  })

  test('outra conversa com a implementadora numa branch separada: roda', async () => {
    const st = team()
    st.conversations.push(makeConv({ id: 'c2', profileId: 'p1', target: 'team', panes: [makePane('claude'), makePane('codex', [], { cwd: 'C:/projeto-volitt/b', branch: 'volitt/b' })] }))
    const { engine } = mountEngine(st)
    engine.runTeam('c1', 'objetivo A'); await tick()
    const r = engine.runTeam('c2', 'objetivo B'); await tick()
    assert.equal(pend.filter((p) => p.req.paneKey.startsWith('c2')).length, 1)
    for (const p of pend.splice(0)) p.stop()
    engine.stop('c1'); engine.stop('c2'); await r
  })

  test('Parar e resposta atrasada depois: a tarefa cancelada não reabre e nada mais é chamado', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(20)
    const review = pend.shift()!
    engine.stop('c1')
    review.stop(); await tick(20)
    review.done(REVIEW('accept')); await tick(20)
    assert.equal(taskOf(state()).state, 'cancelled')
    assert.equal(pend.length, 0)
    assert.equal(callsTo('run').length, 3)
  })
})

describe('T18: resumos e auxiliares', () => {
  test('na Equipe: nenhum título ou resumo por modelo; a memória do projeto recebe um texto local no fim', async () => {
    const { engine, state } = mountEngine(team({ title: 'Nova conversa' }))
    engine.runTeam('c1', 'trocar o cálculo do frete')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(20); pend.shift()!.done(REVIEW('accept'))
    await tick(20)
    assert.equal(callsTo('makeSummary').length, 0)
    assert.equal(callsTo('makeTitle').length, 0)
    assert.equal(taskOf(state()).helpers, 0)
    const s = state()
    assert.equal(s.conversations[0].title, 'trocar o cálculo do frete')
    const mem = s.profiles[0].memory?.find((m) => m.convId === 'c1')
    assert.ok(mem, 'memória local da tarefa')
    assert.match(mem!.summary, /trocar o cálculo do frete/)
  })

  test('respostas do resumo fora de ordem: a mais recente vale', async () => {
    const answers: ((s: string | null) => void)[] = []
    respond('makeSummary', () => new Promise((r) => answers.push(r)))
    const { engine, state } = mountEngine(team({ target: 0 }))
    engine.send('c1', 0, 'primeira'); await tick(); pend.shift()!.done('r1'); await tick(20)
    engine.send('c1', 0, 'segunda'); await tick(); pend.shift()!.done('r2'); await tick(20)
    assert.equal(answers.length, 2)
    answers[1]('resumo novo'); await tick()
    answers[0]('resumo velho'); await tick()
    assert.equal(state().profiles[0].memory?.find((m) => m.convId === 'c1')?.summary, 'resumo novo')
  })

  test('conversa apagada antes do resumo chegar: nada é gravado', async () => {
    let answer!: (s: string | null) => void
    respond('makeSummary', () => new Promise((r) => { answer = r }))
    const { engine, state, update } = mountEngine(team({ target: 0 }))
    engine.send('c1', 0, 'pergunta'); await tick(); pend.shift()!.done('resposta'); await tick(20)
    update((s) => ({ ...s, conversations: [] }))
    answer('resumo'); await tick()
    assert.equal(state().profiles[0].memory?.some((m) => m.convId === 'c1') ?? false, false)
  })

  test('o resumo só usa as CLIs que a conversa já usa, nesta máquina', async () => {
    respond('makeSummary', () => Promise.resolve('resumo'))
    const { engine } = mountEngine(team({ target: 0, panes: [makePane('claude'), makePane('gemini')] }))
    engine.send('c1', 0, 'pergunta'); await tick(); pend.shift()!.done('resposta'); await tick(20)
    assert.deepEqual(callsTo('makeSummary')[0][1], ['claude', 'gemini'])
  })

  test('conversa por SSH: o texto não vai para uma CLI desta máquina; a memória recebe o texto local', async () => {
    const { engine, state } = mountEngine(team({ target: 0, connectionId: 'vps', path: '/srv/app' }))
    engine.send('c1', 0, 'pergunta remota'); await tick(); pend.shift()!.done('resposta remota'); await tick(20)
    assert.equal(callsTo('makeSummary').length, 0)
    assert.match(state().profiles[0].memory?.find((m) => m.convId === 'c1')?.summary ?? '', /pergunta remota/)
  })

  test('auxiliar indisponível (por ex. agy.cmd): recua para o texto local', async () => {
    respond('makeSummary', () => Promise.resolve(null))
    const { engine, state } = mountEngine(team({ target: 0 }))
    engine.send('c1', 0, 'pergunta local'); await tick(); pend.shift()!.done('resposta'); await tick(20)
    assert.equal(callsTo('makeSummary').length, 1)
    assert.match(state().profiles[0].memory?.find((m) => m.convId === 'c1')?.summary ?? '', /pergunta local/)
  })
})

describe('T19: orçamento de chamadas e de tempo', () => {
  test('teto 1 + 2R: a nova tentativa de modelo conta; a revisão que passaria do teto não é chamada', async () => {
    const { engine, state } = mountEngine(team({}, { maxRounds: 2 }, { learnedModels: { codex: [{ id: 'gpt-livre', label: 'GPT livre' }] } }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.fail({ error: 'model_not_found: gpt-velho' })
    await tick(20)
    assert.equal(pend[0].req.model, 'gpt-livre', 'nova tentativa visível com o modelo liberado')
    pend.shift()!.done('feito')
    await tick(20); pend.shift()!.done(REVISE)
    await tick(20); pend.shift()!.done('feito de novo')
    await tick(30)
    assert.equal(pend.length, 0, 'a segunda revisão não foi chamada')
    assert.equal(callsTo('run').length, 5)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'budget_calls'])
    assert.deepEqual(tk.budget.maxCalls, 5)
    assert.deepEqual(tk.calls.map((c: any) => [c.role, c.round, !!c.retry, c.status]),
      [['plan', 0, false, 'ok'], ['writer', 1, false, 'error'], ['writer', 1, true, 'ok'], ['review', 1, false, 'ok'], ['writer', 2, false, 'ok']])
    assert.ok(texts(state(), 'c1').some((x) => /GPT livre/.test(x)), 'a troca de modelo aparece na conversa')
  })

  test('prazo total congelado (30 min) vai em cada chamada; tempo esgotado antes da próxima: pendente, sem chamada', async (t) => {
    const real = Date.now()
    let offset = 0
    t.mock.method(Date, 'now', () => real + offset)
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo'); await tick()
    const first = pend[0].req.deadlineMs
    assert.ok(first > 30 * 60_000 - 5000 && first <= 30 * 60_000, `deadlineMs ${first}`)
    offset = 31 * 60_000
    pend.shift()!.done(HANDOFF); await tick(30)
    assert.equal(pend.length, 0)
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'budget_time'])
  })

  test('o executor interrompe pelo prazo: pendente por tempo, sem nova chamada', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.fail({ endedBy: 'deadline', error: 'Prazo da tarefa esgotado.' })
    await tick(30)
    assert.equal(pend.length, 0)
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'budget_time'])
    assert.equal(taskOf(state()).calls.at(-1).status, 'deadline')
    const mem = state().profiles[0].memory?.find((m) => m.convId === 'c1')?.summary ?? ''
    assert.match(mem, /Situação: pendente/)
    assert.match(mem, /Motivo: o tempo total da tarefa acabou/, 'a memória do projeto diz por que ficou pendente')
  })

  test('prazo configurado no perfil (minutos) entra congelado na tarefa', async () => {
    const { engine, state } = mountEngine(team({}, { teamMinutes: 5 }))
    engine.runTeam('c1', 'objetivo'); await tick()
    assert.equal(taskOf(state()).budget.totalMs, 5 * 60_000)
    assert.ok(pend[0].req.deadlineMs <= 5 * 60_000)
    pend.shift()!.stop(); engine.stop('c1')
  })

  test('SSH: resultado remoto da escritora perdido não é reenviado', async () => {
    const { engine, state } = mountEngine(team({ connectionId: 'vps', path: '/srv/app' }, {}, { learnedModels: { codex: [{ id: 'gpt-livre', label: 'GPT livre' }] } }))
    engine.runTeam('c1', 'objetivo'); await tick()
    assert.equal(pend[0].req.paneKey, 'c1:1', 'sem revisora autônoma por SSH: a escritora recebe o objetivo')
    pend.shift()!.fail({ uncertain: true, error: 'model_not_found? conexão caiu' })
    await tick(30)
    assert.equal(pend.length, 0)
    assert.equal(callsTo('run').length, 1)
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'remote_unknown'])
    assert.equal(taskOf(state()).calls[0].status, 'uncertain')
  })

  test('conexão removida no meio do ciclo: pendente, sem nova chamada nem leitura de diff', async () => {
    const { engine, state, update } = mountEngine(team())
    engine.runTeam('c1', 'objetivo'); await tick()
    update((s) => ({ ...s, connections: s.connections.filter((c) => c.id !== 'local') }))
    pend.shift()!.done(HANDOFF); await tick(30)
    assert.equal(pend.length, 0)
    assert.equal(callsTo('gitDiff').length, 0)
    assert.equal(taskOf(state()).state, 'pending')
  })

  test('esforço que o modelo não oferece não é enviado; escolha manual suportada vai', async () => {
    const { engine } = mountEngine(makeState({ conversations: [makeConv({ panes: [makePane('gemini', [], { effort: 'high' }), makePane('codex', [], { effort: 'high' })] })] }))
    engine.send('c1', 0, 'a'); engine.send('c1', 1, 'b'); await tick()
    assert.deepEqual(pend.map((p) => [p.req.paneKey, p.req.effort]), [['c1:0', undefined], ['c1:1', 'high']])
  })
})

describe('T17: registro por chamada e manifesto', () => {
  test('traço conhecido: cada chamada registrada, uso nulo quando a CLI não informa, contagem igual às chamadas', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo secreto do usuário')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    const impl = pend.shift()!
    impl.emit({ t: 'session', sessionId: 's-1', model: 'gpt-5.5', plan: 'subscription' })
    impl.emit({ t: 'usage', run: { input: 10, output: 5 } })
    impl.done('feito com saída crua C:/Users/fulano/segredo')
    await tick(20)
    // A revisora (Claude) informa a entrada sem o cache, como a CLI real: o registro guarda a entrada total.
    const review = pend.shift()!
    assert.equal(review.req.agent.kind, 'claude')
    review.emit({ t: 'usage', run: { input: 4, cacheRead: 900, cacheWrite: 100, output: 50, costUSD: 0.2 } })
    review.done(REVIEW('accept'))
    await tick(30)
    const tk = taskOf(state())
    const m = buildManifest(tk, { appVersion: '1.2.3' })
    assert.equal(m.calls.length, callsTo('run').length)
    assert.deepEqual(m.calls.map((c) => c.role), ['plan', 'writer', 'review'])
    assert.deepEqual(m.calls.map((c) => c.n), [1, 2, 3])
    assert.equal(m.calls[0].usage, null)
    assert.deepEqual(m.calls[1].usage, { input: 10, output: 5, cacheRead: null, cacheWrite: null, costUSD: null, unit: 'tokens', origin: 'cli' })
    assert.deepEqual(m.calls[2].usage, { input: 1004, output: 50, cacheRead: 900, cacheWrite: 100, costUSD: 0.2, unit: 'tokens', origin: 'cli' })
    assert.deepEqual([m.totals.usageKnown, m.totals.costKnown, m.totals.costUSD, m.totals.input], [2, 1, 0.2, 1014])
    assert.deepEqual(m.calls[1].model, { requested: null, observed: 'gpt-5.5' })
    assert.equal(m.calls[1].auth, 'subscription')
    assert.equal(m.calls[0].auth, null)
    assert.match(m.calls[1].promptHash ?? '', /^[0-9a-f]{64}$/)
    assert.ok(m.calls.every((c) => c.transport === 'local' && c.durationMs >= 0 && c.promptBytes > 0))
    assert.deepEqual([m.task.id, m.task.state, m.task.helpers, m.totals.calls, m.totals.retries], [tk.id, tk.state, 0, 3, 0])
    assert.equal(m.app.version, '1.2.3')
    const json = JSON.stringify(m)
    for (const secret of ['objetivo secreto', 'C:/projeto', 'fulano', 'feito com saída', 'COORDENADORA', 'Claude', 'Codex']) assert.ok(!json.includes(secret), `não exporta "${secret}"`)
    assert.deepEqual(parseManifest(json), m, 'reimportável')
  })
})

describe('T19: a espera pela pessoa (pedido de permissão) fica fora do prazo', () => {
  test('a chamada que esperou estende o prazo das seguintes; a espera vai para o registro e para o manifesto', async (t) => {
    const real = Date.now()
    let offset = 0
    t.mock.method(Date, 'now', () => real + offset)
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo'); await tick()
    offset = 31 * 60_000
    pend.shift()!.finish({ text: HANDOFF, waitMs: 20 * 60_000 }); await tick(30)
    assert.equal(pend.length, 1, '31 min passados, 20 deles esperando a pessoa: a escritora ainda recebe a tarefa')
    const next = pend[0].req.deadlineMs
    assert.ok(next > 19 * 60_000 - 5000 && next <= 19 * 60_000, `o que falta vai para o executor: ${next} ms`)
    const tk = taskOf(state())
    assert.equal(tk.calls[0].waitMs, 20 * 60_000)
    assert.equal(tk.budget.totalMs, 30 * 60_000, 'o orçamento congelado não muda')
    const m = buildManifest(tk, { appVersion: '1.2.3' })
    assert.equal(m.calls[0].waitMs, 20 * 60_000)
    assert.deepEqual(parseManifest(JSON.stringify(m)), m, 'reimportável com a espera')
    pend.shift()!.stop(); engine.stop('c1')
  })

  test('sem espera registrada, 31 min esgotam os 30 como antes', async (t) => {
    const real = Date.now()
    let offset = 0
    t.mock.method(Date, 'now', () => real + offset)
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo'); await tick()
    offset = 31 * 60_000
    pend.shift()!.finish({ text: HANDOFF }); await tick(30)
    assert.equal(pend.length, 0)
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'budget_time'])
    assert.equal(taskOf(state()).calls[0].waitMs, undefined)
  })

  test('taskDeadline: soma só a espera das chamadas do orçamento corrente', () => {
    const budget = { maxCalls: 5, totalMs: 30 * 60_000, deadlineAt: 100 * 60_000 }
    const at = (min: number, waitMs?: number) => ({ startedAt: min * 60_000, ...(waitMs === undefined ? {} : { waitMs }) }) as any
    assert.equal(taskDeadline({ budget: undefined, calls: [] }), undefined, 'tarefa anterior à E4: sem prazo')
    assert.equal(taskDeadline({ budget, calls: [] }), 100 * 60_000)
    // Orçamento começou em 70 min (100 - 30): a chamada de 60 min é de uma rodada anterior e não estende este prazo.
    assert.equal(taskDeadline({ budget, calls: [at(60, 9 * 60_000), at(71, 2 * 60_000), at(80), at(90, 0)] }), 102 * 60_000)
    assert.equal(taskDeadline({ budget, calls: [at(75, -5), at(76, NaN)] }), 100 * 60_000, 'valor inválido não conta')
  })

  test('manifesto recusa espera que não é um número inteiro não negativo', () => {
    const tk = { v: 1, id: 'tk_1', goal: 'g', attempt: 1, revision: 0, state: 'pending', reason: 'budget_time', createdAt: 1, updatedAt: 2, writer: 'w', reviewer: 'r',
      cwd: 'x', config: { command: '', timeoutSec: 600, maxRounds: 3, teamMinutes: 30 }, criteria: [], rounds: [], delivered: false, helpers: 0,
      calls: [{ n: 1, role: 'plan', round: 0, agentKind: 'claude', transport: 'local', model: { requested: null, observed: null }, effort: { requested: null, observed: null },
        auth: null, promptHash: null, promptBytes: 1, outputBytes: 1, startedAt: 1, durationMs: 5000, waitMs: 4000, usage: null, status: 'ok', cause: null }] } as any
    const json = JSON.stringify(buildManifest(tk, { appVersion: null }))
    assert.ok(parseManifest(json))
    for (const bad of ['-1', '1.5', '"10"']) assert.equal(parseManifest(json.replace('"waitMs":4000', `"waitMs":${bad}`)), null, bad)
  })
})
