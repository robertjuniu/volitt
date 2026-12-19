// POST-001 (auditoria pós-implementação): confirmar só a versão efetivamente testada.
// A1: o teste obrigatório passou em d1 e a pasta mudou para d2; dois cliques em Confirmar não podem aceitar d2.
// A2: teste configurado sem resultado (not_run/not_authorized): a confirmação comum fica bloqueada.
// Controles: sem comando a confirmação humana continua; com o teste válido no candidato atual, clique duplo grava
// uma confirmação; falha, tempo esgotado e interrupção continuam vetando.
// Cobertura: motor real (useEngine) com IPC simulado; nenhuma CLI real roda.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { applyTaskEvent, nextEvent, replayTask } from '../src/shared/task-events.ts'
import { canConfirm, confirmTask, taskCheckAuth, type TeamTask } from '../src/shared/acceptance.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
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
/** O que o processo principal devolve ao rodar o teste (padrão: passou, preso ao candidato pedido). */
let checkOut: (req: any) => Record<string, unknown>
const passed = (req: any) => ({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })

beforeEach(() => {
  resetApi(); pend = []; cand = mkCand(); checkOut = passed
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(cand))
  respond('checkRun', ((req: any) => Promise.resolve(checkOut(req))) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const V1 = (decision: string) => '```review\n' + JSON.stringify({ v: 1, decision, criteria: ['c1', 'check'], findings: [] }) + '\n```'
const appState = (o: { solo?: boolean; command?: string; auth?: boolean; maxRounds?: number } = {}) => makeState({
  profiles: [makeProfile({ testCommand: o.command ?? 'npm test', checkAuthId: o.auth === false ? undefined : 'auth1', maxRounds: o.maxRounds ?? 1 })],
  conversations: [makeConv({ profileId: 'p1', target: 'team', ...(o.solo === false ? {} : { autoReview: false }) })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)! as TeamTask
const card = (x: TeamTask, hasCheck = true) => taskView(x, { hasCheck, canAutoCheck: true })

/** Entrega da rodada 1: solo (só a implementação) ou Equipe (plano, implementação e parecer favorável). */
async function delivered(o: Parameters<typeof appState>[0] = {}) {
  const m = mountEngine(appState(o))
  m.engine.runTeam('c1', 'somar')
  if (o.solo === false) { await tick(); pend.shift()!.done(HANDOFF) }
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  if (o.solo === false) { pend.shift()!.done(V1('accept')); await tick(30) }
  return m
}

describe('POST-001 · A1: teste em d1, pasta em d2', () => {
  for (const solo of [true, false]) {
    test(`${solo ? 'solo' : 'Equipe'}: dois cliques não confirmam d2; o teste em d2 libera a confirmação de d2`, async () => {
      const m = await delivered({ solo })
      const id = taskOf(m.state()).id
      assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).check?.candidate], ['test_passed', 'd1'])
      cand = mkCand({ digest: 'd2', files: [{ path: 'soma.ts', status: 'modified', sha: 's2' }] })
      assert.equal(await m.engine.confirm('c1', id, 1), 'changed', 'primeiro clique: a pasta mudou')
      assert.equal(await m.engine.confirm('c1', id, 1), null, 'segundo clique: o teste de d1 não vale para d2')
      const tk = taskOf(m.state())
      assert.deepEqual([tk.state, tk.reason, tk.candidate?.digest, tk.check?.candidate, tk.confirmation], ['pending', 'candidate_changed', 'd2', 'd1', undefined])
      assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 0, 'nenhum evento de confirmação')
      // O cartão não oferece Confirmar; oferece rodar o teste e diz por quê.
      const v = card(tk)
      assert.deepEqual([v.canConfirm, v.check], [false, 'run'])
      assert.match(v.next ?? '', /rodar o teste/)
      assert.match(v.next ?? '', /teste do projeto precisa passar nesta versão/)
      // O teste roda em d2 (preso ao candidato atual): passou → a confirmação de d2 volta a existir.
      await m.engine.runTaskCheck('c1', id)
      assert.equal(callsTo('checkRun').at(-1)![0].expect, 'd2')
      assert.deepEqual([taskOf(m.state()).check?.candidate, card(taskOf(m.state())).canConfirm], ['d2', true])
      assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
      const done = taskOf(m.state())
      assert.deepEqual([done.check?.candidate, done.confirmation?.candidate], ['d2', 'd2'], 'teste e confirmação da mesma versão')
    })
  }

  test('pasta ilegível depois do teste: o teste de d1 não vale para uma versão que não deu para ler', async () => {
    const m = await delivered()
    const id = taskOf(m.state()).id
    cand = mkCand({ ok: false, error: 'git', detail: 'git falhou', complete: false, attribution: 'none', files: [], head: null, digest: '' })
    assert.equal(await m.engine.confirm('c1', id, 1), 'changed')
    assert.equal(await m.engine.confirm('c1', id, 1), null)
    assert.equal(taskOf(m.state()).confirmation, undefined)
  })

  test('o evento segue a mesma regra do botão: confirm aplicado direto (replay) também é recusado', async () => {
    const m = await delivered()
    const id = taskOf(m.state()).id
    cand = mkCand({ digest: 'd2' })
    await m.engine.confirm('c1', id, 1)
    const tk = taskOf(m.state())
    assert.equal(confirmTask(tk, 1, Date.now(), 'd2').applied, false)
    const r = applyTaskEvent(tk, nextEvent(tk, id, { type: 'confirm', revision: 1, candidate: 'd2' }, Date.now()))
    assert.deepEqual([r.ok, r.ok ? undefined : r.problem], [false, 'refused'])
  })
})

describe('POST-001 · A2: teste configurado sem resultado', () => {
  test('not_run/not_authorized: Confirmar fica bloqueado; o cartão pede para configurar o teste', async () => {
    const m = await delivered({ auth: false })
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.reason, tk.check?.status, tk.check?.reason], ['pending', 'check_not_authorized', 'not_run', 'not_authorized'])
    assert.equal(await m.engine.confirm('c1', tk.id, 1), null)
    assert.equal(taskOf(m.state()).confirmation, undefined)
    assert.equal(m.engine.eventsOf(tk.id).filter((e) => e.type === 'confirm').length, 0)
    const v = card(taskOf(m.state()), false)
    assert.deepEqual([v.canConfirm, v.check], [false, 'configure'])
    assert.match(v.next ?? '', /configurar o teste/)
    assert.match(v.next ?? '', /teste do projeto precisa passar nesta versão/)
  })

  for (const [name, out] of [
    ['destino recusado', { status: 'not_run', reason: 'destination' }],
    ['script mudou', { status: 'not_run', reason: 'script_changed' }],
    ['pasta mudou durante o teste', { status: 'unknown', reason: 'candidate_changed', detail: 'a pasta mudou durante o teste' }]
  ] as const) {
    test(`${name}: sem confirmação comum`, async () => {
      checkOut = (req) => ({ ...out, command: 'npm test', cwd: req.cwd })
      const m = await delivered()
      const tk = taskOf(m.state())
      assert.equal(tk.state, 'pending')
      assert.equal(canConfirm(tk), false)
      assert.equal(await m.engine.confirm('c1', tk.id, 1), null)
    })
  }

  test('a tela recarregou antes do teste (sem resultado): confirmar espera o teste da versão atual', async () => {
    const tk: TeamTask = { ...(await (async () => taskOf((await delivered()).state()))()) }
    const lost: TeamTask = { ...tk, state: 'pending', reason: 'controller_lost', check: undefined }
    assert.equal(canConfirm(lost), false)
    assert.equal(card(lost).check, 'run')
  })
})

describe('POST-001 · controles', () => {
  test('sem comando configurado: a confirmação humana continua, identificada', async () => {
    const m = await delivered({ command: '' })
    const tk = taskOf(m.state())
    assert.deepEqual([tk.state, tk.check?.status], ['delivered', 'not_configured'])
    assert.equal(card(tk).canConfirm, true)
    assert.equal(await m.engine.confirm('c1', tk.id, 1), 'confirmed')
    assert.deepEqual([taskOf(m.state()).confirmation?.by, taskOf(m.state()).confirmation?.from, taskOf(m.state()).confirmation?.candidate], ['human', 'delivered', 'd1'])
  })

  test('sem comando e pasta mudada: o segundo clique é a decisão explícita sobre a versão atual', async () => {
    const m = await delivered({ command: '' })
    const id = taskOf(m.state()).id
    cand = mkCand({ digest: 'd2' })
    assert.equal(await m.engine.confirm('c1', id, 1), 'changed')
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
    assert.equal(taskOf(m.state()).confirmation?.candidate, 'd2')
  })

  test('teste válido no candidato atual: clique duplo grava exatamente uma confirmação', async () => {
    const m = await delivered()
    const id = taskOf(m.state()).id
    const both = await Promise.all([m.engine.confirm('c1', id, 1), m.engine.confirm('c1', id, 1)])
    assert.deepEqual(both.filter((x) => x === 'confirmed').length, 1)
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 1)
    assert.equal(await m.engine.confirm('c1', id, 1), null, 'um terceiro clique não muda nada')
    assert.deepEqual([taskOf(m.state()).confirmation?.from, taskOf(m.state()).confirmation?.candidate], ['test_passed', 'd1'])
  })

  for (const [name, status] of [['falha', 'failed'], ['tempo esgotado', 'timed_out'], ['interrupção', 'cancelled']] as const) {
    test(`${name}: o veto continua`, async () => {
      checkOut = (req) => ({ status, exitCode: status === 'failed' ? 1 : null, timedOut: status === 'timed_out', output: 'FAIL', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
      const m = await delivered()
      const tk = taskOf(m.state())
      assert.equal(tk.state, 'vetoed')
      assert.equal(card(tk).canConfirm, false)
      assert.equal(await m.engine.confirm('c1', tk.id, 1), null)
    })
  }

  test('SSH/fora do Windows (unsupported): o teste fica manual e a pessoa decide com a pendência à vista', async () => {
    const tk = taskOf((await delivered()).state())
    // Destino SSH: o app não fotografa a pasta remota, então não há base nem candidato Git (E2 é só Windows local).
    const ssh: TeamTask = { ...tk, connectionId: 'vps', base: undefined, candidate: undefined, state: 'pending', reason: 'check_unsupported',
      check: { status: 'not_run', reason: 'unsupported', origin: 'host', revision: 1, command: 'npm test', at: 1 } }
    assert.equal(canConfirm(ssh), true)
    assert.equal(confirmTask(ssh, 1, 2).task.confirmation?.from, 'pending')
    // Controle: com candidato Git válido, a confirmação continua exigindo o digest atual.
    const local: TeamTask = { ...ssh, connectionId: tk.connectionId, base: tk.base, candidate: tk.candidate }
    assert.equal(confirmTask(local, 1, 2).applied, false)
    assert.equal(confirmTask(local, 1, 2, tk.candidate!.digest).applied, true)
  })
})

// ---------- Revalidação de 10/12/2026 (segunda rodada) ----------
// R1: a tarefa exige `npm test` e o perfil passa a autorizar `npm run lint`. Rodar pelo cartão e confirmar o mesmo
// candidato não pode aceitar a tarefa com o recibo de outro comando. Trocar o critério só por decisão registrada.
// R2: o clique em Confirmar durante a leitura inicial do Git (ao abrir a conversa) espera a leitura e termina.

/** Autorizações como o main as guarda: cada id é de um comando; pedido com outro comando é recusado. */
const AUTH_CMD: Record<string, string> = { auth1: 'npm test', 'auth-test2': 'npm test', 'auth-lint': 'npm run lint' }
const asMain = (req: any) => {
  const command = AUTH_CMD[req.authId]
  if (!command || (req.command !== undefined && req.command !== command)) return { status: 'not_run', reason: 'not_authorized' }
  return { status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command, cwd: req.cwd, timeoutSec: 600, candidate: req.expect }
}
type Mount = ReturnType<typeof mountEngine>
const lintProfile = (m: Mount) => m.update((s) => ({ ...s, profiles: s.profiles.map((p) => ({ ...p, testCommand: 'npm run lint', checkAuthId: 'auth-lint' })) }))
const ranCommands = () => callsTo('checkRun').map(([r]) => AUTH_CMD[r.authId] ?? '?')

describe('POST-001 · R1: o comando pertence à tarefa', () => {
  test('caso da revalidação: tarefa exige npm test, perfil autoriza npm run lint; o cartão não aceita lint nem confirma', async () => {
    checkOut = asMain
    const m = await delivered({ auth: false })
    const id = taskOf(m.state()).id
    assert.deepEqual([taskOf(m.state()).config.command, taskOf(m.state()).state, taskOf(m.state()).reason], ['npm test', 'pending', 'check_not_authorized'])
    lintProfile(m)
    await m.engine.runTaskCheck('c1', id)
    assert.deepEqual(ranCommands().filter((c) => c === 'npm run lint'), [], 'nenhum teste de outro comando roda em nome da tarefa')
    const tk = taskOf(m.state())
    assert.notEqual(tk.check?.command, 'npm run lint', 'o recibo da tarefa não é de lint')
    assert.equal(canConfirm(tk), false)
    assert.equal(await m.engine.confirm('c1', id, 1), null)
    assert.notEqual(taskOf(m.state()).state, 'confirmed')
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 0)
    assert.equal(taskOf(m.state()).config.command, 'npm test', 'o critério da tarefa não muda sozinho')
    // O cartão (como o App o monta): sem autorização de npm test, configurar; a troca para lint é uma ação à parte.
    const cf = taskCheckAuth(tk, m.state().profiles[0])
    const v = taskView(tk, { hasCheck: !!cf.command && !!cf.authId, canAutoCheck: true, adopt: cf.other?.command })
    assert.deepEqual([v.check, v.adopt, v.canConfirm], ['configure', 'npm run lint', false])
    assert.match(v.next ?? '', /trocar o teste exigido para npm run lint/)
    assert.ok(v.facts.some((f) => f.label === 'Teste exigido' && f.value === 'npm test · o projeto agora usa npm run lint'))
  })

  test('mesma regra no cartão e no evento: recibo de outro comando no mesmo digest não confirma', async () => {
    const tk0 = taskOf((await delivered({ auth: false })).state())
    const lint: TeamTask = { ...tk0, state: 'test_passed', reason: undefined, check: { status: 'passed', origin: 'host', revision: 1, command: 'npm run lint', candidate: 'd1', exitCode: 0, later: true, at: 2 } }
    assert.equal(canConfirm(lint), false)
    assert.equal(card(lint).canConfirm, false)
    assert.equal(confirmTask(lint, 1, 3, 'd1').applied, false)
    const r = applyTaskEvent(lint, nextEvent(lint, lint.id, { type: 'confirm', revision: 1, candidate: 'd1' }, 3))
    assert.deepEqual([r.ok, r.ok ? undefined : r.problem], [false, 'refused'])
    // Controle: o mesmo recibo com o comando exigido confirma.
    assert.equal(canConfirm({ ...lint, check: { ...lint.check!, command: 'npm test' } }), true)
  })

  test('autorização fixada no início: com o perfil em lint, "Rodar teste" usa a autorização da tarefa (npm test)', async () => {
    checkOut = (req) => ({ status: 'unknown', reason: 'error', detail: 'não iniciou', command: 'npm test', cwd: req.cwd })
    const m = await delivered()
    const id = taskOf(m.state()).id
    assert.deepEqual([taskOf(m.state()).reason, taskOf(m.state()).config.authId], ['check_error', 'auth1'])
    checkOut = asMain
    lintProfile(m)
    await m.engine.runTaskCheck('c1', id)
    assert.equal(callsTo('checkRun').at(-1)![0].authId, 'auth1')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.check?.command, tk.check?.status, canConfirm(tk)], ['npm test', 'passed', true])
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
  })

  test('autorizar depois o próprio comando exigido continua possível', async () => {
    checkOut = asMain
    const m = await delivered({ auth: false })
    const id = taskOf(m.state()).id
    m.update((s) => ({ ...s, profiles: s.profiles.map((p) => ({ ...p, checkAuthId: 'auth-test2' })) }))
    await m.engine.runTaskCheck('c1', id)
    assert.equal(callsTo('checkRun').at(-1)![0].authId, 'auth-test2')
    assert.deepEqual([taskOf(m.state()).check?.command, taskOf(m.state()).state], ['npm test', 'test_passed'])
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
  })

  test('trocar o critério só por decisão registrada na tarefa: depois dela, lint é o exigido e vale', async () => {
    checkOut = asMain
    const m = await delivered({ auth: false })
    const id = taskOf(m.state()).id
    lintProfile(m)
    const adopt = (m.engine as any).adoptCheck
    assert.equal(typeof adopt, 'function', 'o cartão oferece a decisão')
    assert.equal(adopt('c1', id), true)
    let tk = taskOf(m.state())
    assert.deepEqual([tk.config.command, tk.config.authId], ['npm run lint', 'auth-lint'])
    assert.deepEqual((tk as any).criterionChanges?.map((c: any) => [c.from, c.to, c.revision]), [['npm test', 'npm run lint', 1]])
    assert.ok(tk.criteria.some((c) => c.id === 'check' && c.text.includes('npm run lint')), 'o critério do comando passa a citar lint')
    assert.equal(m.engine.eventsOf(id).filter((e) => (e.type as string) === 'criterion').length, 1)
    assert.equal(canConfirm(tk), false, 'a decisão não confirma nada: o teste novo ainda precisa passar')
    await m.engine.runTaskCheck('c1', id)
    tk = taskOf(m.state())
    assert.deepEqual([tk.check?.command, canConfirm(tk)], ['npm run lint', true])
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed')
    assert.deepEqual(replayTask(m.engine.eventsOf(id)).task, taskOf(m.state()), 'a troca refeita pelos eventos dá a mesma tarefa')
  })

  test('o veto continua: depois de npm test falhar, trocar para lint não é oferecido e nada confirma', async () => {
    checkOut = (req) => ({ status: 'failed', exitCode: 1, output: 'FAIL', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    const m = await delivered()
    const id = taskOf(m.state()).id
    assert.equal(taskOf(m.state()).state, 'vetoed')
    lintProfile(m)
    checkOut = asMain
    assert.equal((m.engine as any).adoptCheck?.('c1', id) ?? false, false)
    await m.engine.runTaskCheck('c1', id)
    assert.equal(callsTo('checkRun').length, 1)
    assert.equal(await m.engine.confirm('c1', id, 1), null)
  })
})

describe('POST-001 · R2: clique durante a leitura inicial do Git', () => {
  /** Abre a conversa (reconferência da pasta) com a leitura do candidato presa até release(). */
  async function opening() {
    const m = await delivered()
    const id = taskOf(m.state()).id
    let release!: () => void
    respond('gitCandidate', () => new Promise((res) => { release = () => { respond('gitCandidate', () => Promise.resolve(cand)); res(cand) } }) as any)
    const open = m.engine.recheckTask('c1')
    await tick()
    return { m, id, open, release: () => release() }
  }

  test('Confirmar enquanto a pasta é reconferida: a ação espera a leitura e termina com uma confirmação', async () => {
    const { m, id, open, release } = await opening()
    const click = m.engine.confirm('c1', id, 1)
    await tick()
    assert.equal(taskOf(m.state()).confirmation, undefined, 'nada gravado antes de a leitura terminar')
    release()
    await open
    assert.equal(await click, 'confirmed', 'o clique termina depois da reconferência')
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 1)
    assert.deepEqual([taskOf(m.state()).confirmation?.by, taskOf(m.state()).confirmation?.candidate], ['human', 'd1'])
  })

  test('a leitura inicial acha d2: o clique feito durante ela não confirma e diz que a pasta mudou', async () => {
    const { m, id, open, release } = await opening()
    const click = m.engine.confirm('c1', id, 1)
    await tick()
    cand = mkCand({ digest: 'd2' })
    release()
    await open
    assert.equal(await click, 'changed')
    assert.equal(taskOf(m.state()).confirmation, undefined)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'candidate_changed'])
  })
})
