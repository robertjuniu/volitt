// Transições da tarefa como eventos (src/shared/task-events.ts, E5 · T20). Puro: sem motor, sem React, sem processo.
// Cobertura: unitário. O replay de uma execução do motor (harness com IPC simulado) está em tests/team-e5.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { CheckRecord, ReviewRecord, TeamTask } from '../src/shared/acceptance.ts'
import { applyTaskEvent, nextEvent, replayTask, type TaskEvent, type TaskEventBody, type TaskStart } from '../src/shared/task-events.ts'

const START: TaskStart = {
  id: 'tk1', goal: 'somar', attempt: 1, writer: 'Codex CLI', reviewer: 'Claude CLI', cwd: 'C:/p', connectionId: 'local', createdAt: 1,
  config: { command: 'npm test', timeoutSec: 600, maxRounds: 2, teamMinutes: 30, authId: 'a1' }, budget: { maxCalls: 5, totalMs: 1_800_000, deadlineAt: 1_800_001 }
}
const CRIT = [{ id: 'c1', text: 'soma certa', source: 'plan' as const }, { id: 'check', text: 'o comando "npm test" passa', source: 'check' as const }]
const passed = (revision: number): CheckRecord => ({ status: 'passed', origin: 'host', revision, command: 'npm test', exitCode: 0, at: 10 })
const failed = (revision: number): CheckRecord => ({ status: 'failed', origin: 'host', revision, command: 'npm test', exitCode: 1, output: 'FAIL', at: 10 })
const review = (revision: number, decision: 'accept' | 'revise', findings: string[] = []): ReviewRecord =>
  ({ status: 'valid', protocol: 'v1', decision, findings, evidence: [], criteria: ['c1', 'check'], revision, by: 'Claude CLI', at: 11 })
const report = { changes: ['soma.ts'], tests: [], pending: [] }

/** Monta a lista de eventos com sequência e horário em ordem. */
function seq(bodies: TaskEventBody[], taskId = 'tk1'): TaskEvent[] {
  return bodies.map((b, i) => ({ v: 1, taskId, seq: i + 1, at: 100 + i, ...b }) as TaskEvent)
}
const run = (bodies: TaskEventBody[]) => {
  const r = replayTask(seq(bodies))
  assert.equal(r.refused, undefined, `recusado: ${JSON.stringify(r.refused)}`)
  return r.task!
}
const round1 = (): TaskEventBody[] => [
  { type: 'start', task: START }, { type: 'plan', brief: { objetivo: 'somar', instrucoes: ['a+b'], criterios: ['soma certa'] }, criteria: CRIT },
  { type: 'round', revision: 1 }, { type: 'delivered', revision: 1, change: 'yes', diffStat: ' soma.ts | 2 +-', writerReport: report }
]

describe('eventos: o ciclo vira uma projeção', () => {
  test('revisora pede correção, a rodada 2 corrige, aceite com teste: mesma decisão do contrato', () => {
    const t = run([
      ...round1(), { type: 'check', revision: 1, check: failed(1) }, { type: 'review', revision: 1, review: review(1, 'revise', ['c1 · diff-r1: trocar - por +']) },
      { type: 'decide', revision: 1, repeated: false, testFilesChanged: false },
      { type: 'round', revision: 2 }, { type: 'delivered', revision: 2, change: 'yes', writerReport: report }, { type: 'check', revision: 2, check: passed(2) },
      { type: 'review', revision: 2, review: review(2, 'accept') }, { type: 'decide', revision: 2, repeated: false, testFilesChanged: false, helpers: 0 }
    ])
    assert.equal(t.state, 'test_passed', 'sem candidato (E2) não chega a "Verificado"')
    assert.equal(t.seq, 12)
    assert.deepEqual(t.rounds.map((r) => [r.revision, r.check?.status, r.review?.decision]), [[1, 'failed', 'revise'], [2, 'passed', 'accept']])
    assert.ok(t.rounds[0].corrections?.some((c) => c.includes('trocar')) && t.rounds[0].corrections?.some((c) => c.includes('falhou')),
      'achado e falha do teste voltam para a escritora')
  })

  test('tarefa solo: sem parecer, teste que passa mostra o teste e a conferência fica com a pessoa', () => {
    const t = run([{ type: 'start', task: { ...START, mode: 'solo', budget: { maxCalls: 2, totalMs: 1, deadlineAt: 2 } } }, ...round1().slice(1),
      { type: 'check', revision: 1, check: passed(1) }, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false }])
    assert.deepEqual([t.state, t.reason, t.review], ['test_passed', undefined, undefined])
  })

  test('sem revisora autônoma (matriz): continua pendente para a pessoa', () => {
    const t = run([{ type: 'start', task: { ...START, noReviewer: 'no_read_only_mode' } }, ...round1().slice(1),
      { type: 'check', revision: 1, check: passed(1) }, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false }])
    assert.deepEqual([t.state, t.reason], ['pending', 'reviewer_unrestricted'])
  })
})

describe('eventos: conferência antes de valer', () => {
  const base = () => run([...round1(), { type: 'check', revision: 1, check: passed(1) }])
  const apply = (t: TeamTask | undefined, body: TaskEventBody, over: Partial<TaskEvent> = {}) =>
    applyTaskEvent(t, { ...nextEvent(t, t?.id ?? 'tk1', body, 500), ...over } as TaskEvent)

  test('versão, tipo, tarefa e sequência', () => {
    const t = base()
    assert.equal(apply(t, { type: 'superseded' }, { v: 2 } as any).problem, 'version')
    assert.equal(apply(t, { type: 'aprovar' } as any).problem, 'type')
    assert.equal(apply(t, { type: 'interrupted' }, { taskId: 'outra' }).problem, 'task')
    assert.equal(apply(t, { type: 'interrupted' }, { seq: t.seq }).problem, 'duplicate')
    assert.equal(apply(t, { type: 'interrupted' }, { seq: t.seq! + 2 }).problem, 'gap')
    assert.equal(apply(t, { type: 'start', task: START }).problem, 'exists')
  })

  test('revisão: evento de outra revisão é recusado; fato vale uma vez; ordem e papel', () => {
    const t = base()
    assert.equal(apply(t, { type: 'check', revision: 1, check: passed(1) }).problem, 'once', 'segundo teste na mesma revisão')
    assert.equal(apply(t, { type: 'review', revision: 2, review: review(2, 'accept') }).problem, 'stale_revision')
    assert.equal(apply(t, { type: 'round', revision: 3 }).problem, 'revision')
    assert.equal(apply(t, { type: 'round', revision: 2 }).problem, 'order', 'rodada nova antes da decisão da anterior')
    assert.equal(apply(t, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false }).problem, 'order', 'decisão sem o parecer obrigatório')
    const solo = run([{ type: 'start', task: { ...START, mode: 'solo' } }, ...round1().slice(1), { type: 'check', revision: 1, check: passed(1) }])
    assert.equal(apply(solo, { type: 'review', revision: 1, review: review(1, 'accept') }).problem, 'role', 'tarefa solo não tem parecer automático')
  })

  test('uma decisão por revisão: a segunda é recusada e não muda nada', () => {
    let t = base()
    t = apply(t, { type: 'review', revision: 1, review: review(1, 'accept') }).task!
    const d = apply(t, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false })
    assert.ok(d.ok)
    const again = apply(d.task, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false })
    assert.deepEqual([again.ok, again.problem, again.task], [false, 'closed', d.task])
  })

  test('resposta atrasada depois do Parar: a entrega de uma escritora cancelada não reatribui o recibo', () => {
    const t = apply(run(round1().slice(0, 3)), { type: 'halt', state: 'cancelled' }).task!
    const late = apply(t, { type: 'delivered', revision: 1, change: 'yes', writerReport: report })
    assert.deepEqual([late.ok, late.problem, late.task!.delivered], [false, 'closed', false])
  })

  test('confirmação: uma vez, na revisão mostrada; com veto, recusada', () => {
    let t = apply(base(), { type: 'review', revision: 1, review: review(1, 'accept') }).task!
    t = apply(t, { type: 'decide', revision: 1, repeated: false, testFilesChanged: false }).task!
    assert.equal(apply(t, { type: 'confirm', revision: 2 }).problem, 'stale_revision')
    const ok = apply(t, { type: 'confirm', revision: 1 })
    assert.equal(ok.task!.state, 'confirmed')
    assert.equal(apply(ok.task, { type: 'confirm', revision: 1 }).problem, 'refused', 'clique repetido não gera outro aceite')
    let v = run([...round1(), { type: 'check', revision: 1, check: failed(1) }, { type: 'review', revision: 1, review: review(1, 'accept') }])
    v = apply(v, { type: 'decide', revision: 1, repeated: true, testFilesChanged: false }).task!
    assert.equal(v.state, 'vetoed')
    assert.equal(apply(v, { type: 'confirm', revision: 1 }).problem, 'refused')
  })

  test('replay com eventos repetidos (recarga) dá a mesma tarefa, sem duplicar rodada nem chamada', () => {
    const evs = seq([...round1(), { type: 'call', call: { n: 1, role: 'writer', round: 1 } as any }, { type: 'check', revision: 1, check: passed(1) }])
    const once = replayTask(evs).task
    const twice = replayTask([...evs, ...evs.slice(2)]).task
    assert.deepEqual(twice, once)
    assert.equal(once!.calls!.length, 1)
  })

  test('replay para no primeiro evento que não vale e diz qual', () => {
    const evs = seq([...round1(), { type: 'check', revision: 2, check: passed(2) }])
    const r = replayTask(evs)
    assert.equal(r.refused?.problem, 'stale_revision')
    assert.equal(r.task!.seq, 4)
  })
})
