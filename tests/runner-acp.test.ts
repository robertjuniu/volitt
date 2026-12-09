// Prazos e cancelamento do executor (src/main/runner.ts, E4 · T16), com processo falso: nenhuma CLI real roda.
// Cobertura: transporte simulado (o Proc falso fala JSON-RPC como um agente ACP, ou fica calado).
// Em cada caso: a execução termina uma vez, o evento 'done' sai uma vez e nenhum timer do executor fica pendente.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { answerPermission, LIMITS, runAgent, setSpawnForTests, stopAll, stopRun } from '../src/main/runner.ts'
import type { AgentEvent, RunRequest } from '../src/shared/types.ts'

const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
const cwd = mkdtempSync(join(tmpdir(), 'volitt-runner-'))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Fake {
  written: any[]
  killed: number
  /** O término remoto foi confirmado (código de saída recebido). */
  exited: boolean
  send(obj: unknown): void
  /** Escreve no stderr do processo. */
  err(text: string): void
  /** Escreve uma linha crua (sem JSON) no stdout do processo. */
  raw(line: string): void
  close(code: number | null): void
}

/** Processo falso. `on` recebe cada mensagem escrita (JSON quando dá; texto cru no CLI de um processo por mensagem). */
function fake(on: (m: any, p: Fake) => void, o: { exited?: boolean } = {}) {
  const lines: ((l: string) => void)[] = []
  const errs: ((t: string) => void)[] = []
  let resolveDone!: (c: number | null) => void
  let closed = false
  const done = new Promise<number | null>((r) => { resolveDone = r })
  const p: Fake = {
    written: [], killed: 0, exited: o.exited ?? true,
    send: (obj) => { if (!closed) for (const f of lines) f(JSON.stringify(obj)) },
    err: (text) => { if (!closed) for (const f of errs) f(text) },
    raw: (line) => { if (!closed) for (const f of lines) f(line) },
    close: (code) => { if (!closed) { closed = true; resolveDone(code) } }
  }
  const proc = {
    write: (s: string) => {
      for (const l of s.split('\n').filter(Boolean)) {
        let m: any = l
        try { m = JSON.parse(l) } catch { /* texto cru */ }
        p.written.push(m)
        queueMicrotask(() => on(m, p))
      }
    },
    end: () => {},
    kill: () => { p.killed++; p.close(null) },
    onLine: (cb: (l: string) => void) => { lines.push(cb) },
    onStderr: (cb: (t: string) => void) => { errs.push(cb) },
    done,
    exited: () => p.exited
  }
  return { p, proc }
}

/** Agente ACP de mentira: responde initialize e session/new; o prompt fica com `prompt`. */
function acp(prompt: (m: any, p: Fake) => void, onCancel?: (p: Fake, promptId: number) => void) {
  let promptId = 0
  return (m: any, p: Fake) => {
    if (m.method === 'initialize') p.send({ jsonrpc: '2.0', id: m.id, result: { agentCapabilities: {} } })
    else if (m.method === 'session/new') p.send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } })
    else if (m.method === 'session/prompt') { promptId = m.id; prompt(m, p) }
    else if (m.method === 'session/cancel') onCancel?.(p, promptId)
  }
}

let n = 0
const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: `r${++n}`, paneKey: `t${n}:0`, connection: { id: 'local', kind: 'local', name: 'Este computador' } as any,
  agent: { id: 'agy', name: 'Antigravity', kind: 'acp', command: 'agy', args: ['acp'] }, cwd, prompt: 'oi', ...over
})
const ssh = { id: 'vps', kind: 'ssh', name: 'VPS', host: '127.0.0.1' } as any

async function run(r: RunRequest, f: ReturnType<typeof fake>, during?: () => void | Promise<void>) {
  setSpawnForTests(async () => f.proc as any)
  const events: AgentEvent[] = []
  const out = runAgent(r, (ev) => events.push(ev))
  await during?.()
  const res = await out
  return { res, events, dones: events.filter((e) => e.t === 'done').length }
}

/**
 * Execução com o horário em que o pedido de permissão chegou: os testes do relógio medem a espera e o tempo correndo
 * a partir dele, em vez de supor quanto o agente leva até pedir (com a máquina ocupada, leva mais).
 */
function startTimed(r: RunRequest, f: ReturnType<typeof fake>) {
  setSpawnForTests(async () => f.proc as any)
  const events: AgentEvent[] = []
  let permAt = 0
  const t0 = Date.now()
  const out = runAgent(r, (ev) => { events.push(ev); if (ev.t === 'permission' && !permAt) permAt = Date.now() })
  const asked = async () => { for (let i = 0; i < 2500 && !permAt; i++) await wait(2); assert.ok(permAt, 'o pedido de permissão não chegou'); return permAt }
  return { out, events, t0, asked }
}
const askEdit = (_m: any, p: Fake) => p.send({ jsonrpc: '2.0', id: 900, method: 'session/request_permission', params: { toolCall: { title: 'Editar' }, options: [{ kind: 'allow_once', optionId: 'a' }] } })
const cancelled = (p: Fake, promptId: number) => p.send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } })

const saved = { ...LIMITS }
let base = 0
beforeEach(() => { Object.assign(LIMITS, { controlMs: 40, graceMs: 40 }); base = timers() })
afterEach(() => { stopAll(); setSpawnForTests(); Object.assign(LIMITS, saved) })

describe('ACP: RPC muda ou silenciosa', () => {
  test('initialize sem resposta expira: erro, processo encerrado, nada pendente', async () => {
    const f = fake(() => {})
    const { res, dones } = await run(req(), f)
    assert.equal(res.ok, false)
    assert.match(res.error ?? '', /não respondeu a tempo/)
    assert.ok(f.p.killed >= 1, 'o processo foi encerrado')
    assert.equal(dones, 1)
    await wait(5)
    assert.equal(timers(), base, 'nenhum timer do executor ficou pendente')
  })

  test('prazo da tarefa com o agente calado: cancela, espera a folga e encerra', async () => {
    const f = fake(acp(() => {}))
    const { res, events, dones } = await run(req({ deadlineMs: 60 }), f)
    assert.equal(res.ok, false)
    assert.equal(res.endedBy, 'deadline')
    assert.ok(!res.stopped, 'prazo não é o Parar do usuário')
    assert.match(res.error ?? '', /prazo/i)
    assert.ok(f.p.written.some((m) => m.method === 'session/cancel'), 'pediu o cancelamento primeiro')
    assert.ok(f.p.killed >= 1, 'encerrou depois da folga')
    assert.equal(dones, 1)
    assert.equal(events.filter((e) => e.t === 'error').length, 1, 'um aviso só, o do prazo')
    assert.equal((events.find((e) => e.t === 'error') as any).kind, 'deadline', 'o painel mostra "Tempo esgotado", não "Falhou"')
    await wait(5)
    assert.equal(timers(), base)
  })

  test('permissão esperando resposta para o prazo; respondida, o tempo que faltava volta a correr', async () => {
    const r = req({ deadlineMs: 300 })
    const f = fake(acp(askEdit, cancelled))
    const { out, events, t0, asked } = startTimed(r, f)
    const permAt = await asked()
    await wait(600)
    const cancelledWhileWaiting = f.p.written.some((m) => m.method === 'session/cancel')
    const answeredAt = Date.now()
    answerPermission(r.runId, 'acp-900', true)
    const res = await out
    const running = (permAt - t0) + (Date.now() - answeredAt)
    assert.ok(events.some((e) => e.t === 'permission'), 'o pedido apareceu para a pessoa')
    assert.equal(cancelledWhileWaiting, false, '600 ms à espera da pessoa, com prazo de 300 ms: nada foi cancelado')
    assert.deepEqual(f.p.written.find((m) => m.id === 900)?.result, { outcome: { outcome: 'selected', optionId: 'a' } }, 'a resposta da pessoa chegou ao agente')
    assert.equal(res.endedBy, 'deadline', 'depois da resposta, o agente calado esgota o que faltava')
    assert.ok(running >= 295, `fora da espera, a execução correu o prazo inteiro (${running} de 300 ms)`)
    assert.ok(Math.abs((res.waitMs ?? 0) - (answeredAt - permAt)) <= 25, `espera registrada ${res.waitMs} ms, medida ${answeredAt - permAt} ms`)
    assert.equal(events.filter((e) => e.t === 'done').length, 1)
    stopAll()
    await wait(5)
    assert.equal(timers(), base)
  })

  test('Parar com permissão aberta: o pedido volta como cancelado, o agente para sozinho e a espera fica registrada', async () => {
    const r = req({ deadlineMs: 300 })
    const f = fake(acp(askEdit, cancelled))
    const { out, events, asked } = startTimed(r, f)
    const permAt = await asked()
    await wait(400)
    const stopAt = Date.now()
    stopRun(r.runId)
    const res = await out
    assert.equal(res.stopped, true)
    assert.ok(!res.endedBy, 'parou pelo Parar, não pelo prazo (que ficou parado na espera)')
    assert.deepEqual(f.p.written.find((m) => m.id === 900)?.result, { outcome: { outcome: 'cancelled' } })
    assert.equal(f.p.killed, 0, 'parou sozinho dentro da folga')
    assert.ok(Math.abs((res.waitMs ?? 0) - (stopAt - permAt)) <= 25, `espera registrada até o Parar: ${res.waitMs} ms, medida ${stopAt - permAt} ms`)
    assert.equal(events.filter((e) => e.t === 'done').length, 1)
    stopAll()
    await wait(5)
    assert.equal(timers(), base)
  })

  test('sem pedido de permissão, nada de espera no resultado', async () => {
    const f = fake(acp((m, p) => p.send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })))
    const { res } = await run(req({ deadlineMs: 500 }), f)
    assert.equal(res.ok, true)
    assert.equal(res.waitMs, undefined)
    stopAll()
  })
})

describe('ACP: Parar e queda', () => {
  test('Parar com agente que ignora o cancelamento: encerrado depois da folga, sem erro', async () => {
    const r = req()
    const f = fake(acp(() => {}))
    const { res, dones } = await run(r, f, async () => { await wait(10); stopRun(r.runId) })
    assert.equal(res.stopped, true)
    assert.equal(res.ok, false)
    assert.equal(res.error, undefined)
    assert.ok(f.p.killed >= 1)
    assert.equal(dones, 1)
    await wait(5)
    assert.equal(timers(), base)
  })

  test('Parar duas vezes e resposta atrasada depois do fim: uma conclusão só', async () => {
    const r = req()
    const f = fake(acp(() => {}, (p, promptId) => { p.send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } }); p.send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } }) }))
    const { res, dones } = await run(r, f, async () => { await wait(10); stopRun(r.runId); stopRun(r.runId) })
    assert.equal(res.stopped, true)
    assert.equal(dones, 1)
    assert.equal(f.p.written.filter((m) => m.method === 'session/cancel').length, 1)
  })

  test('o processo cai no meio da resposta: erro, uma conclusão', async () => {
    const f = fake(acp((_m, p) => p.close(1)))
    const { res, dones } = await run(req(), f)
    assert.equal(res.ok, false)
    assert.ok(res.error)
    assert.ok(!res.uncertain, 'local: o término é conhecido')
    assert.equal(dones, 1)
    await wait(5)
    assert.equal(timers(), base)
  })

  test('SSH: a conexão cai sem o código de saída remoto: término desconhecido', async () => {
    const f = fake(acp((_m, p) => p.close(null)), { exited: false })
    const { res } = await run(req({ connection: ssh }), f)
    assert.equal(res.ok, false)
    assert.equal(res.uncertain, true)
  })

  test('SSH com a saída remota confirmada: não fica desconhecido', async () => {
    const f = fake(acp((_m, p) => p.close(1)), { exited: true })
    const { res } = await run(req({ connection: ssh }), f)
    assert.equal(res.ok, false)
    assert.ok(!res.uncertain)
  })
})

describe('Um processo por mensagem: prazo e SSH', () => {
  const plain = { id: 'plain', name: 'CLI', kind: 'plain' as const, command: 'cli', args: [] }

  test('prazo: o processo é encerrado e nenhum timer fica', async () => {
    const f = fake(() => {})
    const { res, dones } = await run(req({ agent: plain, deadlineMs: 40 }), f)
    assert.equal(res.endedBy, 'deadline')
    assert.ok(f.p.killed >= 1)
    assert.equal(dones, 1)
    await wait(5)
    assert.equal(timers(), base)
  })

  test('Gemini numa pasta sem confiança (stderr real do 0.72.0): erro limpo, tipo "trust" e o mesmo texto no resultado', async () => {
    const gemini = { id: 'gemini', name: 'Gemini CLI', kind: 'gemini' as const, command: 'gemini', args: [] }
    const warn = 'Approval mode overridden to "default" because the current folder is not trusted.'
    const f = fake((m, p) => {
      if (m !== 'oi') return
      p.err(`${warn}\n${warn}\n\u001b[31mGemini CLI is not running in a trusted directory. To proceed, either use \`--skip-trust\`.\u001b[39m\n`)
      p.close(1)
    })
    const { res, events, dones } = await run(req({ agent: gemini }), f)
    const errs = events.filter((e) => e.t === 'error') as any[]
    assert.equal(errs.length, 1)
    assert.equal(errs[0].kind, 'trust')
    assert.match(errs[0].message, /não confia nesta pasta/)
    assert.ok(!errs[0].message.includes('\u001b') && !errs[0].message.includes(warn))
    assert.equal(res.error, errs[0].message, 'a tarefa guarda o mesmo texto limpo')
    assert.equal(dones, 1)
  })

  test('aviso da CLI fora do JSON, com códigos de terminal: o painel de atividade recebe o texto limpo', async () => {
    const gemini = { id: 'gemini', name: 'Gemini CLI', kind: 'gemini' as const, command: 'gemini', args: [] }
    const f = fake((m, p) => { if (m === 'oi') { p.raw('\u001b[33mYOLO mode is enabled.\u001b[0m'); p.close(0) } })
    const { events } = await run(req({ agent: gemini }), f)
    assert.deepEqual(events.filter((e) => e.t === 'log'), [{ t: 'log', text: 'YOLO mode is enabled.' }])
  })

  test('Claude: pedido de permissão aberto além do prazo não interrompe; respondido, a mensagem termina normalmente', async () => {
    const claude = { id: 'claude', name: 'Claude Code', kind: 'claude' as const, command: 'claude', args: [] }
    const r = req({ agent: claude, deadlineMs: 300 })
    const f = fake((m, p) => {
      if (m?.type === 'user') p.send({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: 'a.ts' } } })
      if (m?.type === 'control_response' && m.response?.request_id === 'p1') {
        p.send({ type: 'result', subtype: 'success', is_error: false, result: 'feito', usage: { input_tokens: 1, output_tokens: 1 } })
        p.close(0)
      }
    })
    const { out, events, asked } = startTimed(r, f)
    const permAt = await asked()
    await wait(600)
    const answeredAt = Date.now()
    answerPermission(r.runId, 'p1', true)
    const res = await out
    assert.equal(res.ok, true, `600 ms à espera da pessoa, com prazo de 300 ms: terminou bem (${res.error ?? ''})`)
    assert.ok(!res.endedBy)
    assert.equal(f.p.written.find((m) => m?.type === 'control_response')?.response?.response?.behavior, 'allow')
    assert.ok(!f.p.written.some((m) => m?.request?.subtype === 'interrupt'), 'nenhum pedido de interrupção')
    assert.equal(f.p.killed, 0)
    assert.ok(Math.abs((res.waitMs ?? 0) - (answeredAt - permAt)) <= 25, `espera registrada ${res.waitMs} ms, medida ${answeredAt - permAt} ms`)
    assert.equal(events.filter((e) => e.t === 'done').length, 1)
    await wait(5)
    assert.equal(timers(), base)
  })

  test('SSH sem confirmação do fim remoto: resultado desconhecido (a Equipe não reenvia)', async () => {
    const f = fake((m, p) => { if (m === 'oi') p.close(null) }, { exited: false })
    const { res } = await run(req({ agent: plain, connection: ssh }), f)
    assert.equal(res.ok, false)
    assert.equal(res.uncertain, true)
  })
})
