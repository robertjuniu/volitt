// POST-007 e POST-008 (auditoria pós-implementação): a ponte IPC rejeita no meio de uma etapa, e o app fecha ou a tela
// recarrega com uma chamada em voo. Pelo motor de verdade (useEngine) com a ponte simulada (window.api falso; nenhuma
// CLI roda). Esperado: a falha fica registrada como execução incerta, o painel é liberado, a mensagem da pessoa fica, o
// host é consultado antes de qualquer reenvio e cada tentativa tem um só recibo, que aparece como "iniciada" quando o
// fim não chegou a ser registrado.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { reconcileTasks } from '../src/renderer/src/state.ts'
import { taskFacts } from '../src/renderer/src/task-view.ts'
import { replayTask } from '../src/shared/task-events.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; onEvent: (ev: any, seq?: number) => void; done: (text: string) => void; fail: (e: Error) => void; ret: (r: any) => void }
let pend: Pending[] = []
/** Execuções que o host diz ter em andamento (agentActive). */
let hostRuns: string[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', dirty: [], complete: true, at: 1 }

beforeEach(() => {
  resetApi(); pend = []; hostRuns = []
  respond('run', (req: any, onEvent: any) => new Promise((res, rej) => pend.push({ req, onEvent, done: (text) => res({ ok: true, text }), fail: rej, ret: res })) as any)
  respond('agentActive', () => Promise.resolve(hostRuns.map((runId) => ({ runId, paneKey: 'x', seq: 0, first: 1 }))) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const team = (): AppState => makeState({ profiles: [makeProfile({ maxRounds: 2 })], conversations: [makeConv({ profileId: 'p1', target: 'team' })] })
const solo = (): AppState => makeState({ conversations: [makeConv({})] })
const taskOf = (s: AppState) => (s.conversations[0] as any).tasks!.at(-1)
const msgs = (s: AppState, idx: 0 | 1) => s.conversations[0].panes[idx].messages
const textOf = (m: { parts: any[] }) => m.parts.filter((p) => p.k === 'text').map((p) => p.text).join('')

describe('POST-007: a ponte rejeita a chamada', () => {
  test('Equipe, rejeição antes do despacho (o host não conhece a execução): pendente, recibo incerto, painel livre', async () => {
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    const writer = pend.shift()!
    writer.fail(new Error('Error invoking remote method agent:run: reply was never sent'))
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'bridge_failed'])
    assert.deepEqual(tk.calls.map((c: any) => [c.n, c.role, c.status, c.cause]), [[1, 'plan', 'ok', null], [2, 'writer', 'uncertain', 'bridge']], 'a tentativa tem um recibo')
    assert.equal(callsTo('stop').length, 0, 'nada a parar: o host não tem a execução')
    assert.ok(callsTo('agentActive').length >= 1, 'o host foi consultado')
    // O painel da implementadora está livre: a mensagem seguinte da pessoa sai na hora, sem ficar na fila.
    const before = callsTo('run').length
    m.engine.send('c1', 1, 'e agora?')
    await tick()
    assert.equal(callsTo('run').length, before + 1, 'o envio seguinte chega à ponte')
    assert.equal(msgs(m.state(), 1).some((x) => x.status === 'queued'), false)
    const reply = msgs(m.state(), 1).find((x) => x.id === writer.req.msgId)!
    assert.equal(reply.status, 'error')
    assert.match(reply.error?.message ?? '', /não dá para saber se o agente chegou a rodar/)
  })

  test('Equipe, rejeição depois do despacho (o host ainda roda a execução): o app a interrompe antes de qualquer reenvio', async () => {
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    const writer = pend.shift()!
    hostRuns = [writer.req.runId]
    writer.onEvent({ t: 'text', delta: 'mexendo em soma.ts' }, 1)
    writer.fail(new Error('Object has been destroyed'))
    await tick(30)
    assert.deepEqual(callsTo('stop'), [[writer.req.runId]])
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.calls.at(-1).status], ['pending', 'bridge_failed', 'uncertain'])
    assert.match(tk.note ?? '', /foi interrompida/)
    assert.equal(callsTo('run').filter(([r]) => r.task?.role === 'writer').length, 1, 'nada é reenviado')
  })

  test('evento tardio depois da rejeição não reabre a resposta', async () => {
    const m = mountEngine(solo())
    m.engine.send('c1', 0, 'olá')
    await tick()
    const p = pend.shift()!
    p.fail(new Error('ipc'))
    await tick(10)
    p.onEvent({ t: 'text', delta: 'tarde' }, 5)
    await tick(10)
    const reply = msgs(m.state(), 0).find((x) => x.id === p.req.msgId)!
    assert.equal(reply.status, 'error')
    assert.doesNotMatch(textOf(reply), /tarde/)
  })

  test('conversa comum: a mensagem da pessoa fica, a falha aparece e a próxima mensagem sai (antes ficava na fila)', async () => {
    const m = mountEngine(solo())
    m.engine.send('c1', 0, 'primeira')
    await tick()
    pend.shift()!.fail(new Error('ipc'))
    await tick(10)
    m.engine.send('c1', 0, 'segunda')
    await tick()
    assert.equal(pend.length, 1, 'a segunda mensagem foi despachada')
    assert.deepEqual(msgs(m.state(), 0).filter((x) => x.from === 'user').map((x) => [textOf(x), x.status ?? 'done']), [['primeira', 'done'], ['segunda', 'done']])
  })

  test('controle: retorno ok=false da ponte segue o caminho de falha comum (agent_failed, recibo error)', async () => {
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.ret({ ok: false, text: '', error: 'falhou' })
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.calls.at(-1).status], ['pending', 'agent_failed', 'error'])
    assert.equal(callsTo('stop').length, 0)
  })
})

describe('POST-008: tentativa em voo quando o app fecha ou a tela recarrega', () => {
  test('o recibo da implementadora existe desde o despacho; ao reabrir o app, aparece como iniciada com término incerto', async () => {
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    assert.equal(pend.length, 1, 'a implementadora está rodando')
    const running = taskOf(m.state())
    assert.deepEqual(running.calls.map((c: any) => [c.n, c.role, c.status]), [[1, 'plan', 'ok'], [2, 'writer', 'started']])
    // O app fecha aqui: o que está salvo é reaberto sem o main (state.ts marca como interrompida).
    const saved: AppState = JSON.parse(JSON.stringify(m.state()))
    const reopened = reconcileTasks(saved.conversations[0], 10)
    const tk = (reopened as any).tasks.at(-1)
    assert.equal(tk.state, 'interrupted')
    assert.deepEqual(tk.calls.map((c: any) => [c.n, c.role, c.status]), [[1, 'plan', 'ok'], [2, 'writer', 'started']])
    const fact = taskFacts(tk).find((f) => f.label === 'Chamadas')
    assert.match(fact?.value ?? '', /1 chamada iniciada sem fim registrado/)
    assert.match(fact?.detail ?? '', /implementação da rodada 1: iniciada, término incerto/)
    assert.match(fact?.detail ?? '', /não continua uma etapa depois de fechar ou recarregar/)
  })

  test('fim registrado substitui o recibo iniciado (um recibo por tentativa) e o replay refaz a tarefa', async () => {
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual(tk.calls.map((c: any) => [c.n, c.role, c.status]).slice(0, 2), [[1, 'plan', 'ok'], [2, 'writer', 'ok']])
    assert.equal(tk.calls.filter((c: any) => c.status === 'started').length, tk.state === 'running' ? 1 : 0)
    assert.equal(replayTask(m.engine.eventsOf(tk.id)).refused, undefined)
    assert.equal(taskFacts(tk).some((f) => f.label === 'Chamadas'), false, 'sem chamada aberta, sem o aviso')
  })
})
