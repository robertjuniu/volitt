// E5 no motor (useEngine com IPC simulado): replay dos eventos de uma execução fora do React (T20), mesmo caso solo e
// com revisão (T22), segunda opinião pedida no cartão e mais uma rodada sobre os achados (T21), e a tela que recarrega
// no meio da tarefa (T23: o main guarda a execução; a tela nova retoma sem reenviar).
// Cobertura: transporte simulado (api falso; nenhuma CLI real roda). Coordenadora = Claude (claude), implementadora = Codex.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { replayTask } from '../src/shared/task-events.ts'
import { canConfirm, canExtend, checkable, correctionsFor } from '../src/shared/acceptance.ts'
import { reconcileTasks } from '../src/renderer/src/state.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 }
let cand: any
const mkCand = (over: Record<string, unknown> = {}) => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff --git a/soma.ts b/soma.ts\n-  return a - b\n+  return a + b',
  diffTruncated: false, ...over
})
let checkCode = 0

beforeEach(() => {
  resetApi(); pend = []; cand = mkCand(); checkCode = 0
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(cand))
  respond('checkRun', ((req: any) => Promise.resolve({ status: checkCode === 0 ? 'passed' : 'failed', exitCode: checkCode, durationMs: 1, output: checkCode ? 'FAIL soma' : 'ok',
    command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const V1 = (decision: string, findings: any[] = [], criteria = ['c1', 'check']) => '```review\n' + JSON.stringify({ v: 1, decision, criteria, findings }) + '\n```'
const state = (over: { autoReview?: boolean; maxRounds?: number } = {}) => makeState({
  profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: over.maxRounds ?? 2 })],
  conversations: [makeConv({ profileId: 'p1', target: 'team', ...(over.autoReview === false ? { autoReview: false } : {}) })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)!

describe('T20: a tarefa salva é o replay dos eventos', () => {
  test('Equipe com correção e aceite: os eventos refeitos fora do React dão a mesma tarefa', async () => {
    const m = mountEngine(state())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1('revise', [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'tratar negativos' }]))
    await tick(30); cand = mkCand({ digest: 'd2' }); pend.shift()!.done('corrigido')
    await tick(30); pend.shift()!.done(V1('accept'))
    await tick(30)
    const tk = taskOf(m.state())
    assert.equal(tk.state, 'test_passed')
    const evs = m.engine.eventsOf(tk.id)
    assert.deepEqual(evs.map((e) => e.seq), evs.map((_e, i) => i + 1), 'sequência contínua')
    assert.equal(evs.filter((e) => e.type === 'decide').length, 2, 'uma decisão por revisão')
    const r = replayTask(evs)
    assert.equal(r.refused, undefined)
    assert.deepEqual(r.task, tk)
    assert.deepEqual(JSON.parse(JSON.stringify(r.task)), JSON.parse(JSON.stringify(tk)), 'igual também depois de salvar (JSON)')
  })
})

describe('T22: mesmo caso solo e com revisão', () => {
  test('com revisão: plano, implementação e parecer (3 chamadas); solo: só a implementação (1)', async () => {
    const team = mountEngine(state())
    team.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1('accept'))
    await tick(30)
    const a = taskOf(team.state())
    assert.deepEqual([a.state, a.mode, a.calls!.map((c) => c.role)], ['test_passed', undefined, ['plan', 'writer', 'review']])

    pend = []
    const solo = mountEngine(state({ autoReview: false }))
    solo.engine.runTeam('c1', 'somar')
    await tick()
    assert.equal(pend.length, 1)
    assert.equal(pend[0].req.agent.kind, 'codex', 'o objetivo vai direto para a implementadora')
    assert.match(pend[0].req.prompt, /somar/)
    pend.shift()!.done('feito')
    await tick(30)
    const b = taskOf(solo.state())
    assert.equal(pend.length, 0, 'nenhuma revisão automática')
    // POST-004: a solo começa com uma chamada (uma rodada), mesmo com maxRounds 2 no perfil.
    assert.deepEqual([b.state, b.mode, b.review, b.calls!.map((c) => c.role), b.budget!.maxCalls, b.config.maxRounds], ['test_passed', 'solo', undefined, ['writer'], 1, 1])
    assert.equal(b.check!.status, 'passed')
  })

  test('solo com teste falhando: veta sem gastar outra chamada; a falha volta à mesma implementadora pela ampliação da pessoa', async () => {
    checkCode = 1
    const m = mountEngine(state({ autoReview: false }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    // POST-004: solo = uma chamada; a correção é a rodada a mais pedida no cartão (registrada antes da chamada).
    assert.equal(pend.length, 0)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['vetoed', 'round_limit'])
    const more = m.engine.continueTask('c1', tk.id, correctionsFor(tk))
    await tick()
    assert.match(pend[0].req.prompt, /falhou/)
    cand = mkCand({ digest: 'd2' })
    pend.shift()!.done('tentei')
    await more
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason, taskOf(m.state()).extensions], ['vetoed', 'round_limit', 1])
  })
})

/** Tarefa solo entregue com o teste passando (rodada 1). */
async function soloDelivered(over: { maxRounds?: number } = {}) {
  const m = mountEngine(state({ autoReview: false, ...over }))
  m.engine.runTeam('c1', 'somar')
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  return m
}

describe('T22: segunda opinião pedida no cartão', () => {
  test('sessão nova, só leitura, sobre a versão entregue; aceita: registrada, sem mudar a conferência; uma por versão', async () => {
    const m = await soloDelivered()
    const tk = taskOf(m.state())
    const asked = m.engine.askOpinion('c1', tk.id, true)
    await tick()
    const req = pend[0].req
    assert.deepEqual([req.agent.kind, req.mode, req.sessionId], ['claude', 'dontAsk', undefined], 'Claude em dontAsk, sessão nova')
    assert.match(req.prompt, /SEGUNDA OPINIÃO/)
    assert.match(req.prompt, /\[diff-r1\]/)
    assert.match(req.prompt, /\[check-r1\]/)
    pend.shift()!.done(V1('accept'))
    assert.equal(await asked, 'done')
    const after = taskOf(m.state())
    assert.deepEqual([after.state, after.review?.requested, after.review?.decision, after.review?.candidate], ['test_passed', true, 'accept', 'd1'])
    assert.deepEqual(after.calls!.map((c) => c.role), ['writer', 'review'], 'a chamada pedida entra no registro')
    assert.equal(await m.engine.askOpinion('c1', tk.id, true), null, 'uma decisão por versão: não abre outra')
    assert.equal(pend.length, 0)
  })

  test('pede correção → pendente com os achados; a pessoa escolhe um e pede mais uma rodada à mesma implementadora', async () => {
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    const asked = m.engine.askOpinion('c1', id, true)
    await tick()
    pend.shift()!.done(V1('revise', [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'tratar negativos' }, { criterionId: 'c1', artifactRef: 'diff-r1', observation: 'renomear variável' }]))
    await asked
    let tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'review_revise'])
    assert.ok(canExtend(tk))
    const [first] = correctionsFor(tk)
    const started = m.engine.continueTask('c1', id, [first, 'achado inventado'])
    await tick()
    assert.equal(pend.length, 1)
    assert.equal(pend[0].req.agent.kind, 'codex')
    assert.match(pend[0].req.prompt, /tratar negativos/)
    assert.doesNotMatch(pend[0].req.prompt, /renomear variável|achado inventado/, 'só o achado escolhido, nada fora do cartão')
    cand = mkCand({ digest: 'd2' })
    pend.shift()!.done('corrigido')
    await started
    tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.revision, tk.extensions, tk.review], ['test_passed', 2, 1, undefined], 'a revisão nova invalida o parecer anterior')
    assert.deepEqual(tk.rounds.map((r) => [r.revision, r.correctionsBy]), [[1, 'human'], [2, undefined]])
    assert.equal(tk.budget!.maxCalls, 3, 'uma rodada a mais: 2 chamadas já feitas + 1')
  })

  test('a pasta mudou desde a entrega: nada é perguntado, o cartão passa a mostrar a versão atual', async () => {
    const m = await soloDelivered()
    cand = mkCand({ digest: 'd9' })
    assert.equal(await m.engine.askOpinion('c1', taskOf(m.state()).id, true), 'changed')
    assert.equal(pend.length, 0)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason, taskOf(m.state()).candidate!.digest], ['pending', 'candidate_changed', 'd9'])
  })

  test('a pasta muda enquanto ela lê: o parecer não vale para a versão atual', async () => {
    const m = await soloDelivered()
    const asked = m.engine.askOpinion('c1', taskOf(m.state()).id, true)
    await tick()
    cand = mkCand({ digest: 'd3' })
    pend.shift()!.done(V1('accept'))
    await asked
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'changed_during_review'])
  })

  test('texto livre em vez do bloco: pendente com motivo, e pode pedir de novo (não é uma decisão)', async () => {
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    const asked = m.engine.askOpinion('c1', id, true)
    await tick(); pend.shift()!.done('Parece bom.')
    await asked
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'review_missing'])
    const again = m.engine.askOpinion('c1', id, true)
    await tick()
    assert.equal(pend.length, 1)
    pend.shift()!.done(V1('accept'))
    await again
    assert.equal(taskOf(m.state()).state, 'test_passed')
  })

  test('papéis trocados depois da tarefa: mais uma rodada para antes de despachar (pendente com o motivo)', async () => {
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    const asked = m.engine.askOpinion('c1', id, true)
    await tick(); pend.shift()!.done(V1('revise', [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'x' }]))
    await asked
    m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, coordinator: 1 as const })) }))
    // Revalidação de POST-002: o vínculo gravado na tarefa é reconferido logo antes do despacho; nada é enviado.
    await m.engine.continueTask('c1', id, correctionsFor(taskOf(m.state())))
    assert.equal(pend.length, 0)
    assert.equal(callsTo('run').length, 2)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason, taskOf(m.state()).note], ['pending', 'binding_changed', 'os papéis foram trocados'])
  })
})

/** Recarga: a tela nova sobe com o que foi gravado (JSON), sem nada da memória da anterior. */
const reload = (s: AppState) => mountEngine(JSON.parse(JSON.stringify(s)))
const msgById = (s: AppState, id: string) => s.conversations[0].panes.flatMap((p) => p.messages).find((m) => m.id === id)!
const textOf = (m: { parts: any[] }) => m.parts.filter((p) => p.k === 'text').map((p) => p.text).join('')

describe('T23: a tela recarrega no meio da tarefa', () => {
  test('a implementadora segue no main; a tela nova retoma a resposta pela sequência, não reenvia e deixa a tarefa pendente com a revisão lida do disco', async () => {
    const a = mountEngine(state({ autoReview: false }))
    a.engine.runTeam('c1', 'somar')
    await tick()
    const req = pend[0].req
    const id = taskOf(a.state()).id
    assert.deepEqual([typeof req.msgId, req.task], ['string', { id, role: 'writer', revision: 1 }], 'o pedido leva a mensagem e a etiqueta da tarefa')
    let live: (ev: any, seq: number) => void = () => {}, end: (r: any) => void = () => {}
    respond('agentActive', () => Promise.resolve([{ runId: req.runId, paneKey: req.paneKey, msgId: req.msgId, seq: 2, first: 1, task: req.task,
      call: { agentKind: 'codex', transport: 'local' as const, model: null, effort: null, promptHash: 'h', promptBytes: 10, startedAt: 1 } }]))
    respond('agentAttach', (_id, after, onEvent, onEnd) => {
      live = onEvent; end = onEnd
      onEvent({ t: 'text', delta: ' e' }, 2) // ao vivo antes da resposta do diário: espera e não duplica
      return Promise.resolve({ events: [{ seq: 1, ev: { t: 'text', delta: 'trabalhando' } }, { seq: 2, ev: { t: 'text', delta: ' e' } }].filter((e) => e.seq > after), gap: false })
    })
    const b = reload(a.state())
    const runs = callsTo('run').length
    const resumed = b.engine.resume()
    await tick()
    assert.deepEqual([msgById(b.state(), req.msgId).status, textOf(msgById(b.state(), req.msgId))], ['streaming', 'trabalhando e'], 'a resposta volta a aparecer em andamento, do ponto salvo')
    assert.equal(await b.engine.runTeam('c1', 'outra coisa').then((r) => r.status), 'queued', 'a conversa continua ocupada: nada de segundo ciclo')
    live({ t: 'text', delta: ' pronto' }, 3)
    end({ ok: true, text: 'feito' })
    assert.equal(await resumed, 1)
    await tick(30)
    assert.equal(callsTo('run').length, runs + 1, 'só a mensagem nova da pessoa, na fila do coordenador; a implementadora não recebe nada de novo')
    assert.ok(callsTo('run').slice(runs).every((x) => x[0].agent.kind !== 'codex'))
    const msg = msgById(b.state(), req.msgId)
    assert.deepEqual([msg.status, textOf(msg), msg.runSeq], ['done', 'trabalhando e pronto', 3])
    const tk = taskOf(b.state())
    assert.deepEqual([tk.state, tk.reason, tk.revision, tk.delivered, tk.change, tk.candidate?.digest], ['pending', 'controller_lost', 1, true, 'yes', 'd1'])
    assert.deepEqual(tk.calls!.map((c) => [c.n, c.role, c.round, c.status, c.promptHash]), [[1, 'writer', 1, 'ok', 'h']])
    // POST-001: com teste configurado e sem resultado nesta versão, a pessoa roda o teste antes de confirmar.
    assert.deepEqual([canConfirm(tk), checkable(tk)], [false, true], 'confirmar espera o teste; rodar o teste continua disponível')
    assert.deepEqual(callsTo('agentAck'), [[req.runId]])
  })

  test('depois da recarga: segunda opinião pede correção e mais uma rodada despacha a implementadora com o achado escolhido', async () => {
    // Regressão achada na instância isolada: a revisão parada pela recarga não tinha registro de rodada, as correções
    // se perdiam e a rodada seguinte era recusada (a tarefa ficava "em andamento" sem chamada nenhuma).
    const a = mountEngine(state({ autoReview: false }))
    a.engine.runTeam('c1', 'somar')
    await tick()
    const req = pend.shift()!.req
    let end: (r: any) => void = () => {}
    respond('agentActive', () => Promise.resolve([{ runId: req.runId, paneKey: req.paneKey, msgId: req.msgId, seq: 0, first: 1, task: req.task }]))
    respond('agentAttach', (_id, _after, _onEvent, onEnd) => { end = onEnd; return Promise.resolve({ events: [], gap: false }) })
    const b = reload(a.state())
    const resumed = b.engine.resume()
    await tick(); end({ ok: true, text: 'feito' }); await resumed
    await tick(30)
    const id = taskOf(b.state()).id
    const asked = b.engine.askOpinion('c1', id, true)
    await tick()
    pend.shift()!.done(V1('revise', [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'tratar negativos' }, { criterionId: 'c1', artifactRef: 'diff-r1', observation: 'renomear' }]))
    await asked
    let tk = taskOf(b.state())
    assert.deepEqual([tk.state, tk.reason, tk.rounds.length], ['pending', 'review_revise', 0], 'sem decisão da rodada 1 (a tela recarregou)')
    const started = b.engine.continueTask('c1', id, [correctionsFor(tk)[0]])
    await tick()
    assert.equal(pend.length, 1, 'a implementadora recebe a rodada')
    assert.match(pend[0].req.prompt, /tratar negativos/)
    assert.doesNotMatch(pend[0].req.prompt, /renomear/)
    cand = mkCand({ digest: 'd2' })
    pend.shift()!.done('corrigido')
    await started
    tk = taskOf(b.state())
    assert.deepEqual([tk.state, tk.revision, tk.rounds.map((r) => [r.revision, r.correctionsBy, r.corrections?.length])], ['test_passed', 2, [[1, 'human', 1], [2, undefined, undefined]]])
    assert.equal(replayTask(b.engine.eventsOf(id), taskOf(a.state())).refused, undefined, 'os eventos da tela nova refazem a tarefa a partir da cópia salva')
  })

  test('recarga entre etapas (nenhuma chamada rodando): pendente na hora, com cartão', async () => {
    const a = mountEngine(state({ autoReview: false }))
    a.engine.runTeam('c1', 'somar')
    await tick()
    respond('agentActive', () => Promise.resolve([]))
    const b = reload(a.state())
    const runs = callsTo('run').length
    assert.equal(await b.engine.resume(), 0)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.state, tk.reason, tk.delivered], ['pending', 'controller_lost', false])
    assert.equal(canConfirm(tk), false, 'sem entrega registrada, nada para confirmar')
    assert.ok(b.state().conversations[0].panes[0].messages.some((m) => m.parts[0]?.k === 'task' && (m.parts[0] as any).taskId === tk.id))
    assert.equal(callsTo('run').length, runs)
  })

  test('Parar na execução retomada: o main recebe o pedido e a tarefa fica cancelada', async () => {
    const a = mountEngine(state({ autoReview: false }))
    a.engine.runTeam('c1', 'somar')
    await tick()
    const req = pend[0].req
    let end: (r: any) => void = () => {}
    respond('agentActive', () => Promise.resolve([{ runId: req.runId, paneKey: req.paneKey, msgId: req.msgId, seq: 0, first: 1, task: req.task }]))
    respond('agentAttach', (_id, _after, _onEvent, onEnd) => { end = onEnd; return Promise.resolve({ events: [], gap: false }) })
    const b = reload(a.state())
    const resumed = b.engine.resume()
    await tick()
    b.engine.stop('c1')
    assert.deepEqual(callsTo('stop').at(-1), [req.runId])
    end({ ok: false, stopped: true, text: '' })
    await resumed
    assert.equal(taskOf(b.state()).state, 'cancelled')
  })

  test('main reiniciado ou VOLITT_TASK_HOST=0: o estado salvo marca interrompida e a retomada não muda nada', async () => {
    const a = mountEngine(state({ autoReview: false }))
    a.engine.runTeam('c1', 'somar')
    await tick()
    const saved = a.state()
    respond('agentActive', () => Promise.resolve([]))
    const b = reload({ ...saved, conversations: saved.conversations.map((c) => reconcileTasks(c, 5, new Set())) })
    const runs = callsTo('run').length
    await b.engine.resume()
    assert.deepEqual([taskOf(b.state()).state, callsTo('run').length], ['interrupted', runs])
  })
})
