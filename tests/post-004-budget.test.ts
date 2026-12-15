// POST-004 (auditoria pós-implementação): o orçamento vale em todos os caminhos.
// B1: tarefa de 60 s; o relógio anda 61 s durante o teste, que volta passando: o estado final mostra o prazo esgotado,
// nunca test_passed. B2: tarefa solo com teto de uma chamada; depois da escrita, duas segundas opiniões: nenhuma
// chamada extra começa sem uma ampliação explícita e registrada (e a ampliação válida funciona).
// Controles: solo simples começa com uma chamada mesmo com maxRounds > 1; a Equipe mantém o teto 1 + 2R; número de
// despachos, prazos enviados e recibos conferidos.
// Cobertura: motor real (useEngine) com IPC e relógio simulados; nenhuma CLI real roda.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { canConfirm, canExtend, type TeamTask } from '../src/shared/acceptance.ts'
import { buildManifest, parseManifest } from '../src/shared/manifest.ts'
import { replayTask } from '../src/shared/task-events.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CheckAuthStore, runAuthorizedCheck } from '../src/main/checks.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 }
const CAND = { v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff', diffTruncated: false }
/** Relógio simulado: o teste adianta o Date.now do app (os timers reais continuam). */
const realNow = Date.now
let skew = 0
let checkOut: (req: any) => Record<string, unknown>
const passed = (req: any) => ({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })

beforeEach(() => {
  resetApi(); pend = []; skew = 0; checkOut = passed
  Date.now = () => realNow() + skew
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(CAND) as any)
  respond('checkRun', ((req: any) => Promise.resolve(checkOut(req))) as any)
})
afterEach(() => { Date.now = realNow })

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const V1 = (decision: string) => '```review\n' + JSON.stringify({ v: 1, decision, criteria: ['c1', 'check'], findings: [] }) + '\n```'
const appState = (o: { solo?: boolean; maxRounds?: number; minutes?: number } = {}) => makeState({
  profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: o.maxRounds ?? 1, teamMinutes: o.minutes ?? 30 } as any)],
  conversations: [makeConv({ profileId: 'p1', target: 'team', ...(o.solo === false ? {} : { autoReview: false }) })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)! as TeamTask
const runs = () => callsTo('run').map((c) => c[0])
/** Recibos coerentes: um registro por despacho, cada um com prazo, e nenhum acima do teto. */
function receipts(tk: TeamTask) {
  assert.equal(tk.calls!.length, runs().length, 'um registro por chamada despachada')
  assert.ok(tk.calls!.length <= tk.budget!.maxCalls, `chamadas ${tk.calls!.length} ≤ teto ${tk.budget!.maxCalls}`)
  for (const r of runs()) assert.ok(typeof r.deadlineMs === 'number' && r.deadlineMs > 0, `prazo enviado na chamada ${r.task?.role}`)
}

describe('POST-004 · B1: o prazo acaba durante o teste', () => {
  test('solo de 60 s; o teste leva 61 s e passa: pendente por tempo, nunca test_passed', async () => {
    checkOut = (req) => { skew += 61_000; return passed(req) }
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'budget_time'])
    const req = callsTo('checkRun')[0][0]
    assert.ok(req.deadlineMs > 0 && req.deadlineMs <= 60_000, `teste com o menor prazo (${req.deadlineMs} ms)`)
    assert.equal(tk.check?.status, 'passed', 'o resultado fica registrado como fato')
    assert.match(taskView(tk, { hasCheck: true, canAutoCheck: true }).lead ?? '', /tempo total da tarefa acabou/)
  })

  test('Equipe: depois do teste fora do prazo, a revisão não começa', async () => {
    checkOut = (req) => { skew += 61_000; return passed(req) }
    const m = mountEngine(appState({ solo: false, minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    assert.deepEqual(runs().map((r) => r.task.role), ['plan', 'writer'])
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'budget_time'])
  })

  test('teste mais longo que o saldo: o main corta no prazo da tarefa; sem resultado e sem veto, pendente por tempo', async () => {
    checkOut = (req) => ({ status: 'timed_out', exitCode: null, timedOut: true, deadline: true, durationMs: req.deadlineMs, output: '', command: 'npm test', cwd: req.cwd, timeoutSec: 600 })
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.check?.status, tk.check?.reason], ['pending', 'budget_time', 'unknown', 'deadline'])
  })

  test('o tempo acabou durante a escrita: o teste não começa', async () => {
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick()
    skew += 61_000
    pend.shift()!.done('feito')
    await tick(30)
    assert.equal(callsTo('checkRun').length, 0)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'budget_time'])
  })
})

describe('POST-004 · B2: segunda opinião além do teto', () => {
  test('solo com teto 1: sem ampliação nada é chamado; cada ampliação explícita fica registrada antes da chamada', async () => {
    const m = mountEngine(appState({ maxRounds: 3 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const id = taskOf(m.state()).id
    assert.equal(taskOf(m.state()).budget!.maxCalls, 1)
    assert.equal(taskView(taskOf(m.state()), { hasCheck: true, canAutoCheck: true, reviewer: { ok: true, mode: 'dontAsk' } }).opinionExtends, true, 'o cartão mostra o custo')
    assert.equal(await m.engine.askOpinion('c1', id), 'budget', 'sem ampliação: recusada')
    assert.equal(runs().length, 1, 'nenhuma chamada além da escrita')
    // Ampliação explícita (o botão com "+1 chamada"): gravada antes da chamada, com prazo novo.
    const first = m.engine.askOpinion('c1', id, true)
    await tick()
    let tk = taskOf(m.state())
    assert.deepEqual([tk.grants?.length, tk.budget!.maxCalls], [1, 2])
    assert.equal(runs().length, 2)
    pend.shift()!.done('Parece bom.') // sem o bloco: parecer inválido, pode pedir de novo
    assert.equal(await first, 'done')
    assert.equal(await m.engine.askOpinion('c1', id), 'budget', 'a segunda também precisa de ampliação')
    assert.equal(runs().length, 2)
    const second = m.engine.askOpinion('c1', id, true)
    await tick(); pend.shift()!.done(V1('accept'))
    assert.equal(await second, 'done')
    tk = taskOf(m.state())
    assert.deepEqual([tk.calls!.length, tk.budget!.maxCalls, tk.grants?.length], [3, 3, 2])
    receipts(tk)
    assert.deepEqual(tk.grants!.map((g) => [g.purpose, g.maxCalls, g.revision]), [['opinion', 2, 1], ['opinion', 3, 1]])
    // Os eventos refeitos fora do React dão a mesma tarefa; o manifesto conta as ampliações.
    assert.deepEqual(replayTask(m.engine.eventsOf(id)).task, tk)
    const mf = parseManifest(JSON.stringify(buildManifest(tk, { appVersion: null })))!
    assert.deepEqual([mf.task.limits.maxCalls, mf.task.limits.grants, mf.calls.length], [3, 2, 3])
  })

  test('teste depois da entrega com o tempo esgotado: só com ampliação explícita, e com o menor prazo', async () => {
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const id = taskOf(m.state()).id
    skew += 5 * 60_000
    assert.equal(await m.engine.runTaskCheck('c1', id), 'budget')
    assert.equal(callsTo('checkRun').length, 1, 'só o teste da entrega')
    await m.engine.runTaskCheck('c1', id, true)
    const tk = taskOf(m.state())
    assert.deepEqual(tk.grants!.map((g) => g.purpose), ['check'])
    const req = callsTo('checkRun')[1][0]
    assert.ok(req.deadlineMs > 0 && req.deadlineMs <= 60_000)
    assert.equal(tk.check?.later, true)
  })
})

describe('POST-004 · controles', () => {
  test('solo simples começa com uma chamada mesmo com maxRounds 3: um despacho, com prazo', async () => {
    const m = mountEngine(appState({ maxRounds: 3 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.budget!.maxCalls, tk.config.maxRounds, runs().length], ['test_passed', 1, 1, 1])
    receipts(tk)
    assert.ok(callsTo('checkRun')[0][0].deadlineMs > 0, 'o teste também leva o prazo')
  })

  test('solo com teste falhando: veta sem gastar outra chamada; a correção é a ampliação explícita da pessoa', async () => {
    checkOut = (req) => ({ status: 'failed', exitCode: 1, output: 'FAIL', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    const m = mountEngine(appState({ maxRounds: 3 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    let tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, runs().length], ['vetoed', 'round_limit', 1])
    assert.ok(canExtend(tk))
    checkOut = passed
    const more = m.engine.continueTask('c1', tk.id, [tk.rounds[0].corrections?.[0] ?? `O teste "npm test" falhou (código 1). Saída final:\nFAIL`])
    await tick(); pend.shift()!.done('corrigido')
    await more
    tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.revision, tk.budget!.maxCalls, runs().length], ['test_passed', 2, 2, 2])
    receipts(tk)
  })

  test('Equipe mantém o teto 1 + 2R; cada chamada leva o prazo da tarefa', async () => {
    const m = mountEngine(appState({ solo: false, maxRounds: 2 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1('accept'))
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.budget!.maxCalls, runs().map((r) => r.task.role)], [5, ['plan', 'writer', 'review']])
    receipts(tk)
    const total = tk.budget!.totalMs
    for (const r of runs()) assert.ok(r.deadlineMs <= total)
  })
})

describe('POST-004 · no main: o teste roda com o menor prazo (executor real, fixture benigna)', () => {
  const run = async (t: { after: (fn: () => void) => void }, deadlineMs?: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-post004-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    const store = new CheckAuthStore(undefined, 'win32')
    const auth = store.authorize({ profileId: 'p1', connection: { id: 'local', name: 'Este computador', kind: 'local' }, path: dir, command: `node -e "setTimeout(() => {}, 20000)"`, timeoutSec: 60 })
    assert.ok(auth.ok)
    const t0 = realNow()
    const r = await runAuthorizedCheck(store, { authId: (auth as { authId: string }).authId, cwd: dir, ...(deadlineMs ? { deadlineMs } : {}) }, { platform: 'win32' })
    return { r, ms: realNow() - t0 }
  }
  test('saldo de 800 ms com teste de 60 s: cortado no prazo da tarefa, marcado como prazo', async (t) => {
    const { r, ms } = await run(t, 800)
    assert.deepEqual([r.status, r.deadline], ['timed_out', true])
    assert.ok(ms < 15_000, `parou pelo saldo (${ms} ms), não pelos 60 s do teste`)
  })
  test('prazo maior que o tempo do teste não alonga nada (o tempo do teste continua valendo)', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-post004-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    const store = new CheckAuthStore(undefined, 'win32')
    const auth = store.authorize({ profileId: 'p1', connection: { id: 'local', name: 'Este computador', kind: 'local' }, path: dir, command: `node -e "setTimeout(() => {}, 20000)"`, timeoutSec: 1 })
    assert.ok(auth.ok)
    const r = await runAuthorizedCheck(store, { authId: (auth as { authId: string }).authId, cwd: dir, deadlineMs: 600_000 }, { platform: 'win32' })
    assert.deepEqual([r.status, r.deadline], ['timed_out', undefined], 'expirou pelo tempo do próprio teste: veta como antes')
  })
})

// ---------- Revalidação de 10/12/2026 (segunda rodada) ----------
// Cartão: tarefa de 60 s, entregue com o teste pendente; o comando é autorizado depois e "Rodar teste" é acionado com
// saldo. O executor devolve sucesso para o candidato certo depois de o relógio andar 61 s: o resultado fica no recibo,
// marcado como expirado, e não libera a confirmação. Main: 300 ms de saldo e leitura do candidato de 500 ms: nenhum
// processo começa (o comando deixaria um arquivo como primeiro ato).

/** Tarefa solo de 60 s entregue sem autorização; a pessoa autoriza o mesmo comando depois. */
async function pendingCheck() {
  const m = mountEngine(makeState({
    profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: undefined, maxRounds: 1, teamMinutes: 1 } as any)],
    conversations: [makeConv({ profileId: 'p1', target: 'team', autoReview: false })]
  }))
  m.engine.runTeam('c1', 'somar')
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'check_not_authorized'])
  assert.equal(callsTo('checkRun').length, 0, 'sem autorização, nada rodou')
  m.update((s) => ({ ...s, profiles: s.profiles.map((p) => ({ ...p, checkAuthId: 'auth1' })) }))
  return { m, id: taskOf(m.state()).id }
}
const cardOf = (tk: TeamTask) => taskView(tk, { hasCheck: true, canAutoCheck: true })

describe('POST-004 · revalidação: o prazo vale no teste pelo cartão', () => {
  test('caso da revalidação: sucesso devolvido 61 s depois fica registrado e expirado, sem test_passed nem Confirmar', async () => {
    const { m, id } = await pendingCheck()
    checkOut = (req) => { skew += 61_000; return passed(req) }
    assert.equal(await m.engine.runTaskCheck('c1', id), undefined)
    const tk = taskOf(m.state())
    assert.equal(callsTo('checkRun').length, 1)
    assert.deepEqual([tk.check?.status, tk.check?.exitCode, tk.check?.later, tk.check?.candidate], ['passed', 0, true, 'd1'], 'o recibo guarda o que o processo devolveu')
    assert.equal((tk.check as any)?.expired, true, 'marcado como expirado')
    assert.deepEqual([tk.state, tk.reason], ['pending', 'budget_time'])
    assert.equal(canConfirm(tk), false)
    assert.equal(cardOf(tk).canConfirm, false)
    assert.equal(await m.engine.confirm('c1', id, 1), null)
    assert.equal(taskOf(m.state()).confirmation, undefined)
    assert.equal(tk.grants?.length ?? 0, 0, 'nenhuma ampliação')
    // O cartão oferece rodar de novo, só com a ampliação explícita.
    assert.deepEqual([cardOf(tk).check, cardOf(tk).checkExtends], ['run', true])
  })

  test('o prazo acaba durante a leitura do candidato pelo cartão: o teste não é pedido ao main', async () => {
    const { m, id } = await pendingCheck()
    respond('gitCandidate', () => { skew += 61_000; return Promise.resolve(CAND) as any })
    await m.engine.runTaskCheck('c1', id)
    assert.equal(callsTo('checkRun').length, 0, 'nenhum pedido de execução depois do prazo')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.check?.status, tk.check?.reason], ['pending', 'budget_time', 'unknown', 'deadline'])
    assert.equal(canConfirm(tk), false)
  })

  test('controle: teste que terminou dentro do prazo continua valendo depois; a pessoa revisa e confirma mais tarde', async () => {
    const { m, id } = await pendingCheck()
    await m.engine.runTaskCheck('c1', id)
    assert.equal(taskOf(m.state()).state, 'test_passed')
    assert.equal((taskOf(m.state()).check as any)?.expired, undefined)
    skew += 10 * 60_000
    assert.equal(cardOf(taskOf(m.state())).canConfirm, true)
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
  })

  test('controle: depois do teste expirado, a ampliação explícita registra o grant e o teste no prazo novo vale', async () => {
    const { m, id } = await pendingCheck()
    checkOut = (req) => { skew += 61_000; return passed(req) }
    await m.engine.runTaskCheck('c1', id)
    checkOut = passed
    assert.equal(await m.engine.runTaskCheck('c1', id), 'budget', 'sem ampliação: recusado')
    assert.equal(callsTo('checkRun').length, 1)
    await m.engine.runTaskCheck('c1', id, true)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.grants?.map((g) => g.purpose), tk.state, (tk.check as any)?.expired], [['check'], 'test_passed', undefined])
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
    assert.deepEqual(replayTask(m.engine.eventsOf(id)).task, taskOf(m.state()))
  })

  test('B1 no laço: o sucesso depois do prazo também fica expirado e não libera a confirmação', async () => {
    checkOut = (req) => { skew += 61_000; return passed(req) }
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.check?.status, (tk.check as any)?.expired], ['pending', 'budget_time', 'passed', true])
    assert.equal(canConfirm(tk), false)
    assert.equal(await m.engine.confirm('c1', tk.id, 1), null)
  })

  test('controle de espera por permissão: a escrita esperou a pessoa 3 min; o teste depois disso ainda está no prazo', async () => {
    respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text, waitMs: 3 * 60_000 }) })) as any)
    const m = mountEngine(appState({ minutes: 1 }))
    m.engine.runTeam('c1', 'somar')
    await tick()
    skew += 3 * 60_000 + 20_000
    pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.equal(tk.calls![0].waitMs, 3 * 60_000)
    assert.deepEqual([tk.state, (tk.check as any)?.expired, canConfirm(tk)], ['test_passed', undefined, true])
  })
})

describe('POST-004 · revalidação no main: o saldo é recalculado depois das esperas (executor real, fixture benigna)', () => {
  /** Comando cujo primeiro ato é criar `iniciou.txt` na pasta: prova direta de que o processo começou. */
  const setup = (t: { after: (fn: () => void) => void }) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-post004r-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    const store = new CheckAuthStore(undefined, 'win32')
    const auth = store.authorize({ profileId: 'p1', connection: { id: 'local', name: 'Este computador', kind: 'local' }, path: dir,
      command: `node -e "require('fs').writeFileSync('iniciou.txt', String(process.pid))"`, timeoutSec: 60 })
    assert.ok(auth.ok)
    return { dir, store, authId: (auth as { authId: string }).authId }
  }
  const slowRead = (ms: number) => async () => { await new Promise((r) => setTimeout(r, ms)); return 'd1' }

  test('300 ms de saldo e leitura do candidato de 500 ms: nenhum processo começa', async (t) => {
    const { dir, store, authId } = setup(t)
    const t0 = realNow()
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, expect: 'd1', deadlineMs: 300 }, { platform: 'win32', bind: slowRead(500) })
    const ms = realNow() - t0
    assert.equal(existsSync(join(dir, 'iniciou.txt')), false, 'o processo não começou')
    assert.deepEqual([r.status, r.reason, r.deadline, r.exitCode], ['not_run', 'deadline', true, undefined])
    assert.ok(ms < 1500, `voltou logo depois da leitura (${ms} ms)`)
  })

  test('o mesmo com o prazo absoluto que o app envia (deadlineAt)', async (t) => {
    const { dir, store, authId } = setup(t)
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, expect: 'd1', deadlineAt: realNow() + 300 } as any, { platform: 'win32', bind: slowRead(500) })
    assert.equal(existsSync(join(dir, 'iniciou.txt')), false)
    assert.deepEqual([r.status, r.reason], ['not_run', 'deadline'])
  })

  test('prazo já vencido na chegada: nem a leitura do candidato acontece', async (t) => {
    const { dir, store, authId } = setup(t)
    let reads = 0
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, expect: 'd1', deadlineAt: realNow() - 1 } as any, { platform: 'win32', bind: async () => { reads++; return 'd1' } })
    assert.deepEqual([r.status, r.reason, reads, existsSync(join(dir, 'iniciou.txt'))], ['not_run', 'deadline', 0, false])
  })

  test('controle: saldo de 10 s com a mesma leitura de 500 ms: o processo começa e passa', async (t) => {
    const { dir, store, authId } = setup(t)
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, expect: 'd1', deadlineMs: 10_000 }, { platform: 'win32', bind: slowRead(500) })
    assert.equal(existsSync(join(dir, 'iniciou.txt')), true, 'o processo começou')
    assert.deepEqual([r.status, r.candidate], ['passed', 'd1'])
  })

  test('autorização de outro comando: o main recusa o pedido da tarefa (POST-001) e nada começa', async (t) => {
    const { dir, store, authId } = setup(t)
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, command: 'npm test' } as any, { platform: 'win32' })
    assert.deepEqual([r.status, r.reason, existsSync(join(dir, 'iniciou.txt'))], ['not_run', 'not_authorized', false])
  })
})

describe('POST-004 · caracterização: solo escolhido x recuo da Equipe para a conferência humana', () => {
  const failing = (req: any) => ({ status: 'failed', exitCode: 1, output: 'FAIL', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })

  test('solo escolhido pela pessoa com 3 rodadas no perfil: teto de 1 chamada; a falha veta sem nova escrita', async () => {
    checkOut = failing
    const m = mountEngine(appState({ maxRounds: 3 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.mode, tk.budget!.maxCalls, runs().map((r) => r.task.role), tk.state], ['solo', 1, ['writer'], 'vetoed'])
  })

  test('Equipe com revisão escolhida e leitura sem prova (recuo): teto 3 com 3 rodadas; falha repetida despacha 2 escritas, sem plano nem revisão', async () => {
    respond('readAccess', () => Promise.resolve({ ok: false, reason: 'read_unproven' }) as any)
    checkOut = failing
    const m = mountEngine(appState({ solo: false, maxRounds: 3 }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done('feito')
    await tick(30)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.mode, tk.noReviewer, tk.budget!.maxCalls], [undefined, 'read_unproven', 3])
    assert.deepEqual(runs().map((r) => r.task.role), ['writer', 'writer'], 'duas escritas, nenhuma chamada de plano ou revisão')
    assert.deepEqual([tk.state, tk.reason], ['vetoed', 'no_new_information'])
    receipts(tk)
  })
})
