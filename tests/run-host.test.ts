// Posse das execuções no processo principal (E5 · T23): diário com sequência (src/main/run-journal.ts), cópia das
// tarefas (src/main/task-host.ts), regras dos canais novos (ipc-guard) e a junção no carregamento (state.ts).
// Cobertura: unitário (sem Electron, sem processo). O ensaio de recarga do motor está em tests/team-e5.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { RunJournal } from '../src/main/run-journal.ts'
import { TaskHost } from '../src/main/task-host.ts'
import { isRunRequest, PAYLOADS } from '../src/main/ipc-guard.ts'
import { mergeHosted, reconcileTasks } from '../src/renderer/src/state.ts'
import type { TeamTask } from '../src/shared/acceptance.ts'
import { makeConv } from './support/builders.ts'

const text = (delta: string) => ({ t: 'text' as const, delta })
const OK = { ok: true, text: 'feito' }

describe('diário das execuções', () => {
  test('cada evento ganha um número; com a tela original viva, o fim tira a execução do diário', () => {
    const j = new RunJournal()
    j.start({ runId: 'r1', paneKey: 'c1:1', msgId: 'm1' })
    assert.deepEqual([j.push('r1', text('a')), j.push('r1', text('b'))], [1, 2])
    assert.equal(j.push('outra', text('x')), 0, 'execução desconhecida')
    assert.equal(j.finish('r1', OK), false)
    assert.deepEqual(j.active(), [])
  })

  test('tela recarregou: a execução fica, a nova retoma depois do que já tinha e confirma o fim', () => {
    const j = new RunJournal()
    j.start({ runId: 'r1', paneKey: 'c1:1', msgId: 'm1', task: { id: 'tk1', role: 'writer', revision: 1 } })
    j.push('r1', text('a')); j.push('r1', text('b'))
    assert.deepEqual(j.orphanAll(), ['r1'])
    j.push('r1', text('c'))
    assert.equal(j.finish('r1', OK, 50), true, 'o main avisa a tela atual')
    assert.equal(j.push('r1', text('depois')), 0, 'nada entra depois do fim')
    const [info] = j.active()
    assert.deepEqual([info.runId, info.msgId, info.task?.id, info.seq, info.done?.ok, info.endedAt], ['r1', 'm1', 'tk1', 3, true, 50])
    const att = j.attach('r1', 2)!
    assert.deepEqual([att.events.map((e) => e.seq), att.gap, att.done?.text], [[3], false, 'feito'])
    j.ack('r1')
    assert.equal(j.attach('r1', 0), null)
  })

  test('limite por execução: os mais antigos saem e quem retoma antes deles fica sabendo (gap)', () => {
    const j = new RunJournal({ maxEvents: 3 })
    j.start({ runId: 'r1', paneKey: 'c1:0' })
    for (const d of ['1', '2', '3', '4', '5']) j.push('r1', text(d))
    assert.equal(j.active()[0].first, 3)
    assert.equal(j.attach('r1', 1)!.gap, true)
    assert.deepEqual([j.attach('r1', 2)!.gap, j.attach('r1', 2)!.events.map((e) => e.seq)], [false, [3, 4, 5]])
    const b = new RunJournal({ maxBytes: 40 })
    b.start({ runId: 'r2', paneKey: 'c1:0' })
    b.push('r2', text('x'.repeat(30))); b.push('r2', text('y'.repeat(30)))
    assert.equal(b.active()[0].first, 2, 'limite de memória também')
  })

  test('ack só tira execução que terminou; órfãs terminadas além do limite saem pelas mais antigas', () => {
    const j = new RunJournal({ keepDone: 1 })
    j.start({ runId: 'r1', paneKey: 'c1:0' }); j.start({ runId: 'r2', paneKey: 'c2:0' })
    j.orphanAll()
    j.ack('r1')
    assert.equal(j.active().length, 2, 'em andamento: ack não apaga')
    j.finish('r1', OK, 1); j.finish('r2', OK, 2)
    assert.deepEqual(j.active().map((r) => r.runId), ['r2'])
  })
})

const task = (seq: number, over: Partial<TeamTask> = {}) => ({ id: 'tk1', seq, state: 'running', revision: 1, ...over }) as TeamTask

describe('cópia das tarefas no main', () => {
  test('vale a de maior sequência, na mesma conversa; o limite tira as mais antigas', () => {
    const h = new TaskHost(2)
    assert.equal(h.put('c1', task(2)), true)
    assert.equal(h.put('c1', task(2, { state: 'pending' })), false, 'mesma sequência: atrasada')
    assert.equal(h.put('c1', task(1)), false)
    assert.equal(h.put('c2', task(9)), false, 'outra conversa não troca a tarefa')
    assert.equal(h.put('c1', task(3, { state: 'pending' })), true)
    assert.deepEqual(h.snapshot().map((x) => [x.convId, x.task.seq, x.task.state]), [['c1', 3, 'pending']])
    h.put('c1', task(1, { id: 'tk2' })); h.put('c1', task(1, { id: 'tk3' }))
    assert.deepEqual(h.snapshot().map((x) => x.task.id), ['tk2', 'tk3'])
  })
})

describe('canais novos: forma antes de qualquer efeito', () => {
  const req = { runId: 'r1', paneKey: 'c1:1', connection: { id: 'local', kind: 'local' }, agent: { id: 'codex', kind: 'codex', command: 'codex' }, cwd: 'C:/p', prompt: 'x' }
  test('pedido com mensagem e tarefa conhecidas; papel ou revisão fora do esperado é recusado', () => {
    assert.ok(isRunRequest({ ...req, msgId: 'm1', task: { id: 'tk1', role: 'writer', revision: 1 } }))
    assert.equal(isRunRequest({ ...req, task: { id: 'tk1', role: 'admin', revision: 1 } }), false)
    assert.equal(isRunRequest({ ...req, task: { id: 'tk1', role: 'writer', revision: -1 } }), false)
    assert.equal(isRunRequest({ ...req, msgId: '' }), false)
  })
  test('retomar, confirmar e guardar a cópia', () => {
    assert.ok(PAYLOADS['agent:active']([]))
    assert.equal(PAYLOADS['agent:active'](['x']), false)
    assert.ok(PAYLOADS['agent:attach'](['r1', 0]))
    assert.equal(PAYLOADS['agent:attach'](['r1', -1]), false)
    assert.equal(PAYLOADS['agent:attach'](['r1', 1.5]), false)
    assert.ok(PAYLOADS['agent:ack'](['r1']))
    assert.ok(PAYLOADS['task:put'](['c1', { id: 'tk1', seq: 1 }]))
    assert.equal(PAYLOADS['task:put'](['c1', { id: 'tk1', seq: 0 }]), false)
    assert.equal(PAYLOADS['task:put'](['c1', { id: 'tk1', seq: 1, goal: 'x'.repeat(2_000_001) }]), false, 'tamanho limitado')
    assert.equal(PAYLOADS['task:put'](['c1', [task(1)]]), false)
    assert.ok(PAYLOADS['task:snapshot']([]))
  })
})

describe('carregamento: histórico salvo + o que o main guarda', () => {
  test('cópia mais nova do main vence; mais velha não; tarefa que a tela não gravou entra', () => {
    const conv = makeConv({ tasks: [task(3)] })
    const [a] = mergeHosted([conv], [{ convId: 'c1', task: task(5, { state: 'pending' }) }])
    assert.deepEqual([a.tasks![0].seq, a.tasks![0].state], [5, 'pending'])
    const [b] = mergeHosted([conv], [{ convId: 'c1', task: task(2, { state: 'pending' }) }])
    assert.equal(b, conv)
    const [c] = mergeHosted([conv], [{ convId: 'c1', task: task(1, { id: 'tk9' }) }, { convId: 'outra', task: task(1, { id: 'tk8' }) }])
    assert.deepEqual(c.tasks!.map((x) => x.id), ['tk1', 'tk9'])
  })

  test('tarefa que o main conhece (a tela só recarregou) fica aberta; a que ele não conhece (app reiniciou) é interrompida', () => {
    const conv = makeConv({ tasks: [task(3), task(2, { id: 'tk2' })] })
    const r = reconcileTasks(conv, 7, new Set(['tk1']))
    assert.deepEqual(r.tasks!.map((x) => [x.id, x.state]), [['tk1', 'running'], ['tk2', 'interrupted']])
    assert.equal(r.panes[0].messages.filter((m) => m.parts[0]?.k === 'task').length, 1, 'cartão só da interrompida')
    assert.deepEqual(reconcileTasks(conv, 7).tasks!.map((x) => x.state), ['interrupted', 'interrupted'], 'sem o main (VOLITT_TASK_HOST=0): como antes')
  })
})
