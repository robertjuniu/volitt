// POST-002 (auditoria pós-implementação): escrever e verificar no mesmo destino.
// C: o plano começa em A e o painel da implementadora passa para B antes do despacho. Escrever em B e testar A tem
// de ser impossível: a tarefa para antes de escrever e diz por quê. O mesmo com troca de agente ou de papéis entre
// etapas. Controle: worktree escolhida antes do início escreve, compara e testa nessa worktree.
// Cobertura: motor real (useEngine) com IPC simulado; nenhuma CLI real roda.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { canExtend, correctionsFor, type TeamTask } from '../src/shared/acceptance.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
import { applyTaskEvent, nextEvent, replayTask } from '../src/shared/task-events.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const A = 'C:/projeto', B = 'C:/projeto-b'
const snap = (root: string) => ({ v: 1 as const, ok: true, root, head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 })
const mkCand = (over: Record<string, unknown> = {}) => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff --git a/soma.ts b/soma.ts\n+x', diffTruncated: false, ...over
})
let checkCode = 0

beforeEach(() => {
  resetApi(); pend = []; checkCode = 0
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', ((cwd: string) => Promise.resolve(snap(cwd))) as any)
  respond('gitCandidate', ((base: any) => Promise.resolve(mkCand({ root: base.root }))) as any)
  respond('checkRun', ((req: any) => Promise.resolve({ status: checkCode ? 'failed' : 'passed', exitCode: checkCode, durationMs: 1, output: checkCode ? 'FAIL' : 'ok',
    command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const V1 = (decision: string) => '```review\n' + JSON.stringify({ v: 1, decision, criteria: ['c1', 'check'], findings: [] }) + '\n```'
const appState = (o: { writerCwd?: string; maxRounds?: number } = {}) => makeState({
  profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: o.maxRounds ?? 1 })],
  conversations: [makeConv({ profileId: 'p1', target: 'team', path: A, panes: [{ agentId: 'claude', model: '', effort: '', mode: '', messages: [] },
    { agentId: 'codex', model: '', effort: '', mode: '', messages: [], ...(o.writerCwd ? { cwd: o.writerCwd } : {}) }] })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)! as TeamTask
const writerCalls = () => callsTo('run').map((c) => c[0]).filter((r: any) => r.task?.role === 'writer')
const allText = (s: AppState) => s.conversations[0].panes.flatMap((p) => p.messages.flatMap((m) => [...m.parts.map((x: any) => x.text ?? ''), m.error?.message ?? ''])).join('\n')
type Mount = ReturnType<typeof mountEngine>
const mapPane1 = (m: Mount, patch: Record<string, unknown>) => m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, panes: [c.panes[0], { ...c.panes[1], ...patch }] as typeof c.panes })) }))

/** Nenhum efeito de escrita ou verificação fora do destino da tarefa (o caso que a auditoria reproduziu). */
function sameDestination(s: AppState) {
  const tk = taskOf(s)
  for (const r of writerCalls()) assert.equal(r.cwd, tk.cwd, 'a implementadora só recebe a pasta da tarefa')
  for (const [req] of callsTo('checkRun')) assert.equal(req.cwd, tk.cwd, 'o teste roda na pasta da tarefa')
  for (const [cwd] of callsTo('gitSnapshot')) assert.equal(cwd, tk.cwd, 'a foto é da pasta da tarefa')
}

describe('POST-002 · C: o destino muda entre o plano e a escrita', () => {
  test('painel da implementadora passa de A para B durante o plano: para antes de escrever e explica', async () => {
    const m = mountEngine(appState())
    m.engine.runTeam('c1', 'somar')
    await tick()
    assert.equal(pend[0].req.task.role, 'plan')
    mapPane1(m, { cwd: B, branch: 'volitt/x-b-1' })
    pend.shift()!.done(HANDOFF)
    await tick(30)
    sameDestination(m.state())
    assert.equal(writerCalls().length, 0, 'nada foi enviado à implementadora')
    assert.equal(callsTo('checkRun').length, 0, 'nada a testar')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.cwd, tk.state, tk.reason, tk.delivered ?? false], [A, 'pending', 'binding_changed', false])
    assert.match(tk.note ?? '', /C:\/projeto-b/)
    assert.match(taskView(tk, { hasCheck: true, canAutoCheck: true }).lead ?? '', /destino da tarefa mudou/)
    assert.match(allText(m.state()), /Nada foi enviado/)
  })

  test('agente da implementadora trocado durante o plano: para antes de escrever', async () => {
    const m = mountEngine(appState())
    m.engine.runTeam('c1', 'somar')
    await tick()
    mapPane1(m, { agentId: 'gemini' })
    pend.shift()!.done(HANDOFF)
    await tick(30)
    assert.equal(writerCalls().length, 0)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'binding_changed'])
  })

  test('papéis trocados durante o plano: para antes de escrever', async () => {
    const m = mountEngine(appState())
    m.engine.runTeam('c1', 'somar')
    await tick()
    m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, coordinator: 1 as const })) }))
    pend.shift()!.done(HANDOFF)
    await tick(30)
    assert.equal(writerCalls().length, 0)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'binding_changed'])
  })

  test('agente da coordenadora trocado enquanto a implementadora escreve: a revisão não é pedida a outro agente', async () => {
    const m = mountEngine(appState())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, panes: [{ ...c.panes[0], agentId: 'gemini' }, c.panes[1]] as typeof c.panes })) }))
    pend.shift()!.done('feito')
    await tick(30)
    assert.equal(callsTo('run').filter((c) => c[0].task?.role === 'review').length, 0)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.delivered, tk.check?.cwd], ['pending', 'binding_changed', true, A], 'a entrega e o teste de A ficam registrados')
    sameDestination(m.state())
  })

  test('pasta trocada entre rodadas: a segunda escrita não sai; a primeira fica registrada em A', async () => {
    checkCode = 1
    const m = mountEngine(appState({ maxRounds: 2 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    mapPane1(m, { cwd: B })
    pend.shift()!.done(V1('accept'))
    await tick(30)
    sameDestination(m.state())
    assert.equal(writerCalls().length, 1, 'só a primeira escrita, em A')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.revision, tk.check?.status], ['pending', 'binding_changed', 1, 'failed'])
  })
})

describe('POST-002 · controle', () => {
  test('worktree escolhida antes do início: escrita, foto, diff e teste na worktree', async () => {
    const m = mountEngine(appState({ writerCwd: B }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1('accept'))
    await tick(30)
    const tk = taskOf(m.state())
    sameDestination(m.state())
    assert.deepEqual([tk.cwd, writerCalls().length, tk.base?.root, tk.check?.cwd, tk.state], [B, 1, B, B, 'test_passed'])
    assert.equal(writerCalls()[0].cwd, B)
  })

  test('troca de pasta depois do fim da tarefa não afeta nada', async () => {
    const m = mountEngine(appState())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1('accept'))
    await tick(30)
    mapPane1(m, { cwd: B })
    assert.equal(taskOf(m.state()).state, 'test_passed')
  })
})

// ---------- Revalidação de 10/12/2026 (segunda rodada) ----------
// A correção pedida pelo cartão espera o outro painel (consulta manual). Durante a espera a pasta da implementadora
// passa de A para B, ou a definição dela é trocada por outra com o mesmo nome. A continuação usa o vínculo gravado na
// tarefa e o reconfere logo antes do despacho: pendente com motivo, zero despacho ao destino novo.
// Tarefa antiga sem identidade: histórico preservado e pedido de reconciliação. Controle: mesma escritora e worktree
// escolhida antes do início seguem, com escrita, git e teste na worktree.

const W = 'C:/projeto-wt'
const soloState = (o: { writerCwd?: string } = {}) => {
  const s = appState(o)
  return { ...s, conversations: s.conversations.map((c) => ({ ...c, autoReview: false })) }
}
const otherCodex = { id: 'segunda-definicao', name: 'Codex', kind: 'codex' as const, command: 'codex', args: [] }
/** Primeira escrita no destino da tarefa e teste falho: a correção (ampliação pela pessoa) fica disponível. */
async function failedOnce(o: { writerCwd?: string } = {}) {
  checkCode = 1
  const m = mountEngine(soloState(o))
  m.engine.runTeam('c1', 'somar')
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  const tk = taskOf(m.state())
  assert.deepEqual([tk.state, canExtend(tk)], ['vetoed', true])
  return { m, id: tk.id, chosen: correctionsFor(tk) }
}
/** Consulta manual no painel da coordenadora: ocupa o painel até liberar. */
async function busyOther(m: Mount) {
  m.engine.send('c1', 0, 'consulta manual')
  await tick()
  const q = pend.find((p) => !p.req.task)!
  assert.ok(q, 'a consulta manual está em andamento')
  return () => { pend.splice(pend.indexOf(q), 1); q.done('resposta') }
}
const writerAgents = () => writerCalls().map((r: any) => r.agent?.id)
/** Responde ao que estiver despachado (no código anterior, a escrita no destino novo) até a correção terminar. */
async function drain(more: Promise<unknown>) {
  let done = false
  more.finally(() => { done = true })
  for (let i = 0; i < 20 && !done; i++) { await tick(100); for (const p of pend.splice(0)) p.done('feito') }
  await more
}

describe('POST-002 · revalidação: a correção espera o outro painel', () => {
  test('caso 1: a pasta da implementadora passa de A para B durante a espera: zero escrita em B, pendente com motivo', async () => {
    const { m, id, chosen } = await failedOnce()
    const release = await busyOther(m)
    const more = m.engine.continueTask('c1', id, chosen)
    await tick(50)
    mapPane1(m, { cwd: B })
    release()
    await drain(more)
    await tick(30)
    assert.deepEqual(writerCalls().map((r: any) => r.cwd), [A], 'só a primeira escrita, em A')
    assert.deepEqual(callsTo('checkRun').map(([r]) => r.cwd), [A])
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.match(tk.note ?? '', /pasta da implementadora mudou/)
    assert.match(allText(m.state()), /Nada foi enviado ao destino novo/)
    sameDestination(m.state())
  })

  test('caso 2: outra definição com o mesmo nome "Codex" entre as rodadas: a correção não vai para ela', async () => {
    const { m, id, chosen } = await failedOnce()
    m.update((s) => ({ ...s, agents: [...s.agents, otherCodex], conversations: s.conversations.map((c) => ({ ...c, panes: [c.panes[0], { ...c.panes[1], agentId: otherCodex.id }] as typeof c.panes })) }))
    await drain(m.engine.continueTask('c1', id, chosen))
    await tick(30)
    assert.deepEqual(writerAgents(), ['codex'], 'só a primeira escrita, com a definição do início')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.match(tk.note ?? '', /outra definição/)
  })

  test('caso 2 durante a espera: a definição muda enquanto o outro painel responde: zero despacho à nova', async () => {
    const { m, id, chosen } = await failedOnce()
    const release = await busyOther(m)
    const more = m.engine.continueTask('c1', id, chosen)
    await tick(50)
    m.update((s) => ({ ...s, agents: [...s.agents, otherCodex], conversations: s.conversations.map((c) => ({ ...c, panes: [c.panes[0], { ...c.panes[1], agentId: otherCodex.id }] as typeof c.panes })) }))
    release()
    await drain(more)
    await tick(30)
    assert.deepEqual(writerAgents(), ['codex'])
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'binding_changed'])
  })

  test('tarefa antiga sem identidade: nada é despachado, o histórico fica e a pessoa reconcilia antes de corrigir', async () => {
    const first = await failedOnce()
    // A mesma tarefa gravada por uma versão anterior (sem o vínculo), aberta numa tela nova.
    const s0 = first.m.state()
    const old = { ...taskOf(s0) } as any
    delete old.bind
    const m = mountEngine({ ...s0, conversations: s0.conversations.map((c) => ({ ...c, tasks: [old] })) })
    const before = JSON.stringify(taskOf(m.state()))
    const runsBefore = writerCalls().length
    let r: unknown
    await drain(m.engine.continueTask('c1', old.id, first.chosen).then((x) => { r = x }))
    await tick(30)
    assert.equal(r, null)
    assert.equal(writerCalls().length, runsBefore, 'nenhum despacho')
    assert.equal(JSON.stringify(taskOf(m.state())), before, 'o histórico da tarefa fica como estava')
    assert.match(allText(m.state()), /vincul/i)
    const card = taskView(taskOf(m.state()), { hasCheck: true, canAutoCheck: true })
    assert.equal(card.reconcile, true)
    assert.match(card.next ?? '', /vincular esta tarefa/)
    // Reconciliação: a pessoa confere e vincula a tarefa à implementadora e à pasta atuais (as mesmas do registro).
    const reconcile = (m.engine as any).reconcileTask
    assert.equal(typeof reconcile, 'function')
    assert.equal(reconcile('c1', old.id), true)
    assert.deepEqual((taskOf(m.state()) as any).bind?.agents, ['claude', 'codex'])
    checkCode = 0
    const more = m.engine.continueTask('c1', old.id, first.chosen)
    await tick(); pend.shift()!.done('corrigido')
    await more
    assert.equal(writerCalls().at(-1).cwd, A)
    assert.equal(taskOf(m.state()).state, 'test_passed')
  })

  test('tarefa antiga com a pasta já diferente do registro: a reconciliação é recusada (nada é vinculado ao destino novo)', async () => {
    const first = await failedOnce()
    const s0 = first.m.state()
    const old = { ...taskOf(s0) } as any
    delete old.bind
    const m = mountEngine({ ...s0, conversations: s0.conversations.map((c) => ({ ...c, tasks: [old], panes: [c.panes[0], { ...c.panes[1], cwd: B }] as typeof c.panes })) })
    assert.equal((m.engine as any).reconcileTask?.('c1', old.id) ?? false, false)
    assert.equal((taskOf(m.state()) as any).bind, undefined)
  })
})

describe('POST-002 · revalidação: controle positivo', () => {
  test('mesma escritora e worktree escolhida antes do início: a correção espera o painel e segue na worktree', async () => {
    const { m, id, chosen } = await failedOnce({ writerCwd: W })
    const release = await busyOther(m)
    const more = m.engine.continueTask('c1', id, chosen)
    await tick(50)
    assert.equal(writerCalls().length, 1, 'esperando o outro painel')
    checkCode = 0
    release()
    await tick(400)
    const w = writerCalls().at(-1)
    assert.ok(w, 'a correção foi despachada')
    w && pend.splice(pend.findIndex((p) => p.req === w), 1)[0].done('corrigido')
    await more
    await tick(30)
    // Argumentos efetivos: escrita, git e teste na worktree, com a mesma definição de agente e conexão.
    assert.deepEqual(writerCalls().map((r: any) => [r.cwd, r.agent?.id, r.connection?.id]), [[W, 'codex', 'local'], [W, 'codex', 'local']])
    assert.deepEqual(callsTo('gitSnapshot').map(([cwd]) => cwd), [W])
    assert.ok(callsTo('gitCandidate').length >= 2 && callsTo('gitCandidate').every(([base]) => base.root === W), 'o candidato é lido da worktree')
    assert.deepEqual(callsTo('checkRun').map(([r]) => r.cwd), [W, W])
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.revision, tk.cwd], ['test_passed', 2, W])
  })
})

// ---------- Contador de rodadas na parada por vínculo trocado ----------
// A parada por vínculo trocado acontece antes de qualquer despacho: a rodada a mais pedida pela pessoa não é gravada.
// O cartão continua "rodada 1 de N"; o orçamento, as correções da rodada e o aviso de rodada pedida ficam como estavam.
// Controle: sem troca, a ampliação é gravada uma vez e a correção sai.

const roundFacts = (tk: TeamTask) => ({
  round: taskView(tk, { hasCheck: true, canAutoCheck: true }).round,
  extensions: tk.extensions ?? 0,
  budget: tk.budget,
  corrections: tk.rounds.map((r) => r.corrections ?? [])
})

describe('POST-002 · a parada por vínculo trocado não conta rodada', () => {
  test('pasta de A para B durante a espera: o cartão segue "rodada 1 de N" e nada da ampliação fica gravado', async () => {
    const { m, id, chosen } = await failedOnce()
    const before = roundFacts(taskOf(m.state()))
    const release = await busyOther(m)
    const more = m.engine.continueTask('c1', id, chosen)
    await tick(50)
    mapPane1(m, { cwd: B })
    release()
    await drain(more)
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.equal(writerCalls().length, 1, 'nenhum despacho além da primeira escrita')
    assert.deepEqual(roundFacts(tk), before)
    assert.doesNotMatch(allText(m.state()), /Você pediu mais uma rodada/)
  })

  test('outra definição com o mesmo nome antes do pedido: o mesmo, sem espera', async () => {
    const { m, id, chosen } = await failedOnce()
    const before = roundFacts(taskOf(m.state()))
    m.update((s) => ({ ...s, agents: [...s.agents, otherCodex], conversations: s.conversations.map((c) => ({ ...c, panes: [c.panes[0], { ...c.panes[1], agentId: otherCodex.id }] as typeof c.panes })) }))
    await drain(m.engine.continueTask('c1', id, chosen))
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.deepEqual(writerAgents(), ['codex'])
    assert.deepEqual(roundFacts(tk), before)
  })

  test('controle: sem troca, a ampliação é gravada uma vez e a correção sai', async () => {
    const { m, id, chosen } = await failedOnce()
    const before = roundFacts(taskOf(m.state()))
    checkCode = 0
    const more = m.engine.continueTask('c1', id, chosen)
    await tick(); pend.shift()!.done('corrigido')
    await more
    await tick(30)
    const tk = taskOf(m.state())
    assert.equal(tk.state, 'test_passed')
    assert.equal(writerCalls().length, 2)
    assert.equal(tk.extensions ?? 0, before.extensions + 1)
    assert.deepEqual(roundFacts(tk).round, { n: 2, max: before.round.max + 1 })
    assert.deepEqual(tk.rounds.find((r) => r.revision === 1)?.corrections, chosen)
    assert.match(allText(m.state()), /Você pediu mais uma rodada/)
  })
})

describe('POST-002 · evento binding_drift', () => {
  test('só onde a correção podia ser pedida, na revisão atual; o replay dá a mesma tarefa', async () => {
    const { m, id, chosen } = await failedOnce()
    const vetoed = taskOf(m.state())
    // Revisão antiga: recusado. Tarefa que já passou no teste (sem correção a pedir): recusado.
    assert.equal(applyTaskEvent(vetoed, nextEvent(vetoed, id, { type: 'binding_drift', revision: 0, note: 'x' }, Date.now())).problem, 'stale_revision')
    const passed = { ...vetoed, state: 'test_passed' as const, check: { ...vetoed.check!, status: 'passed' as const } }
    assert.equal(applyTaskEvent(passed, nextEvent(passed, id, { type: 'binding_drift', revision: 1, note: 'x' }, Date.now())).ok, false)
    // Pela tela: pendente com o motivo, e os eventos refeitos dão exatamente a tarefa gravada.
    mapPane1(m, { cwd: B })
    await drain(m.engine.continueTask('c1', id, chosen))
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'binding_drift').length, 1)
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'extend').length, 0)
    assert.deepEqual(replayTask(m.engine.eventsOf(id)).task, tk)
    // A pendência não oferece outra correção: o caminho é uma tarefa nova com o destino que a pessoa quiser.
    assert.equal(canExtend(tk), false)
  })
})
