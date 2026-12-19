// Revalidação independente do Volitt (REV-001 a REV-007 e continuidade/autoria). Cada caso tem a regressão e um
// controle positivo. Cobertura: funções puras do contrato, o motor de verdade (useEngine) com a ponte simulada e o
// executor real do teste só com comandos benignos em pasta temporária. Nenhuma CLI de IA, conta ou rede é usada.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import {
  canConfirm, checkProblem, taskCheckAuth, withCriterion, withOpinion, type CheckRecord, type ReviewRecord, type TeamTask
} from '../src/shared/acceptance.ts'
import { applyTaskEvent, nextEvent } from '../src/shared/task-events.ts'
import { summarize } from '../src/shared/candidate.ts'
import { bindingConfig, bindingDrift, bindingOf, localSummary, shareContext, sideText } from '../src/renderer/src/engine.ts'
import { activityFeed } from '../src/renderer/src/activity-feed.ts'
import { taskFacts, taskView } from '../src/renderer/src/task-view.ts'
import { CheckRuns, isCheckTaskRef } from '../src/main/check-runs.ts'
import { CheckAuthStore, runAuthorizedCheck } from '../src/main/checks.ts'
import { loadStore, storeFiles } from '../src/main/store.ts'
import { PAYLOADS } from '../src/main/ipc-guard.ts'
import type { CheckRunResult } from '../src/shared/acceptance.ts'
import * as acceptance from '../src/shared/acceptance.ts'
import type { Connection } from '../src/shared/types.ts'
import { makeConv, makePane, makeProfile, makeState, msg } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const tmp = mkdtempSync(join(tmpdir(), 'volitt-rev-'))
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
let nDir = 0
const freshDir = () => { const d = join(tmp, `d${++nDir}`); mkdirSync(d); return d }

// ---------- Fixtures puras ----------
const mkCand = (over: Record<string, unknown> = {}) => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff', diffTruncated: false, ...over
}) as any
const passed = (over: Partial<CheckRecord> = {}): CheckRecord => ({ status: 'passed', origin: 'host', revision: 1, command: 'npm test', timeoutSec: 600, exitCode: 0, candidate: 'd1', later: true, at: 10, ...over })
const task = (over: Partial<TeamTask> = {}): TeamTask => ({
  v: 1, id: 'tk1', goal: 'somar', attempt: 1, revision: 1, state: 'test_passed', createdAt: 0, updatedAt: 0, writer: 'Codex', reviewer: 'Claude CLI',
  cwd: 'C:/proj', connectionId: 'local', config: { command: 'npm test', timeoutSec: 600, maxRounds: 2 },
  criteria: [{ id: 'c1', text: 'soma certa', source: 'plan' }, { id: 'check', text: 'o comando "npm test" passa', source: 'check' }],
  rounds: [], delivered: true, change: 'yes', candidate: summarize(mkCand()), check: passed(), seq: 5,
  bind: { coordinator: 0, agents: ['claude', 'codex'], connectionId: 'local', cwds: ['C:/proj', 'C:/proj'] }, ...over
})
const ev = (t: TeamTask, body: any, at = 20) => applyTaskEvent(t, nextEvent(t, t.id, body, at))

describe('REV-001: A → B → A não reaproveita o recibo de A', () => {
  test('controle: o teste exigido passou nesta versão, sem troca: confirma', () => {
    assert.equal(canConfirm(task()), true)
  })

  test('troca para B e volta para A: o recibo antigo vai para o histórico e não libera a confirmação', () => {
    const t0 = task()
    const b = ev(t0, { type: 'criterion', revision: 1, command: 'npm run lint', timeoutSec: 600 })
    assert.ok(b.ok)
    assert.deepEqual([b.task!.check, b.task!.supersededChecks?.length, canConfirm(b.task!)], [undefined, 1, false])
    const a = ev(b.task!, { type: 'criterion', revision: 1, command: 'npm test', timeoutSec: 600 }, 21)
    assert.ok(a.ok)
    const back = a.task!
    assert.equal(back.config.command, 'npm test')
    assert.equal(back.check, undefined, 'o recibo de A não volta a ser o teste desta revisão')
    assert.equal(canConfirm(back), false, 'A → B → A exige rodar de novo')
    assert.deepEqual(back.supersededChecks, [t0.check], 'o recibo fica no histórico, igual')
    assert.deepEqual(back.criterionChanges?.map((c) => [c.from, c.to]), [['npm test', 'npm run lint'], ['npm run lint', 'npm test']])
  })

  test('o redutor recusa o recibo antigo (pedido antes das trocas) e o de outra versão; aceita a nova execução da revisão vigente', () => {
    let t = ev(task(), { type: 'criterion', revision: 1, command: 'npm run lint', timeoutSec: 600 }).task!
    t = ev(t, { type: 'criterion', revision: 1, command: 'npm test', timeoutSec: 600 }, 21).task!
    const old = ev(t, { type: 'later_check', revision: 1, check: passed({ at: 30 }) }, 30)
    assert.deepEqual([old.ok, old.problem], [false, 'refused'], 'recibo sem a troca vigente')
    const other = ev(t, { type: 'later_check', revision: 1, check: passed({ criterion: 2, candidate: 'd9', at: 31 }) }, 31)
    assert.deepEqual([other.ok, other.problem], [false, 'refused'], 'concordância de candidato')
    const good = ev(t, { type: 'later_check', revision: 1, check: passed({ criterion: 2, at: 32 }) }, 32)
    assert.ok(good.ok)
    assert.equal(canConfirm(good.task!), true, 'a nova execução desta revisão confirma')
  })

  test('checkProblem diz por que um recibo verde não vale', () => {
    const t = task({ criterionChanges: [{ at: 1, revision: 1, from: 'npm test', to: 'npm run lint' }, { at: 2, revision: 1, from: 'npm run lint', to: 'npm test' }] })
    assert.equal(checkProblem(t, passed()), 'criterion_changed')
    assert.equal(checkProblem(t, passed({ criterion: 2 })), undefined)
    assert.equal(checkProblem(task(), passed({ expired: true })), 'budget_time')
    assert.equal(checkProblem(task(), passed({ revision: 0 })), 'check_error')
    assert.equal(checkProblem(task(), passed({ command: 'npm run lint' })), 'criterion_changed')
  })
})

describe('REV-003: o limite individual do teste é o congelado na tarefa', () => {
  test('perfil ajustado de 5 s para 600 s: a tarefa continua com a autorização e o limite dela', () => {
    const t = { config: { command: 'npm test', timeoutSec: 5, maxRounds: 2, authId: 'auth-5' } } as Pick<TeamTask, 'config'>
    assert.deepEqual(taskCheckAuth(t, { testCommand: 'npm test', testTimeoutSec: 600, checkAuthId: 'auth-600' }), { command: 'npm test', timeoutSec: 5, authId: 'auth-5' })
    // Controle: mesmo comando e mesmo limite, autorizado de novo no perfil: vale a autorização nova.
    assert.deepEqual(taskCheckAuth(t, { testCommand: 'npm test', testTimeoutSec: 5, checkAuthId: 'auth-5b' }), { command: 'npm test', timeoutSec: 5, authId: 'auth-5b' })
  })

  test('trocar só o limite é decisão registrada (fromSec → toSec), nunca automática', () => {
    const r = withCriterion(task({ config: { command: 'npm test', timeoutSec: 5, maxRounds: 2 } }), { command: 'npm test', timeoutSec: 60 }, 40)
    assert.equal(r.applied, true)
    assert.deepEqual(r.task.criterionChanges!.map((c) => [c.from, c.to, c.fromSec, c.toSec]), [['npm test', 'npm test', 5, 60]])
    assert.equal(withCriterion(task(), { command: 'npm test', timeoutSec: 600 }, 41).applied, false, 'nada muda, nada é registrado')
  })

  test('main: autorização de 600 s com o pedido congelado em 1 s expira em 1 s; o prazo total ainda corta', { skip: process.platform !== 'win32' && 'executor real só no Windows' }, async () => {
    const dir = freshDir()
    const store = new CheckAuthStore(undefined, 'win32')
    const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
    const auth = store.authorize({ profileId: 'p1', connection: local, path: dir, command: 'node -e "setTimeout(() => {}, 20000)"', timeoutSec: 600 })
    assert.ok(auth.ok)
    const authId = (auth as { authId: string }).authId
    const t0 = Date.now()
    const r = await runAuthorizedCheck(store, { authId, cwd: dir, timeoutSec: 1 }, { platform: 'win32' })
    assert.deepEqual([r.status, r.timeoutSec], ['timed_out', 1])
    assert.ok(Date.now() - t0 < 15000, 'não esperou os 600 s da autorização')
    // O pedido nunca alonga: 900 s pedidos com autorização de 600 s ficam em 600 s (aqui cortado pelo prazo total de 1,5 s).
    const r2 = await runAuthorizedCheck(store, { authId, cwd: dir, timeoutSec: 900, deadlineMs: 1500 }, { platform: 'win32' })
    assert.equal(r2.timeoutSec, 600)
    assert.equal(r2.deadline, true, 'o prazo total da tarefa ainda limita a execução')
  })
})

describe('REV-004: parecer não reclassifica evidência inválida como teste verde', () => {
  const opinion = (over: Partial<ReviewRecord> = {}): ReviewRecord =>
    ({ status: 'valid', protocol: 'v1', decision: 'accept', findings: [], evidence: [], criteria: ['c1', 'check'], revision: 1, by: 'Claude CLI', at: 50, candidate: 'd1', ...over })
  const base = (check: CheckRecord) => task({ state: 'pending', reason: 'budget_time', check, review: undefined })

  test('segunda opinião que aceita, com o teste vencido: continua pendente pelo prazo e sem Confirmar', () => {
    const r = withOpinion(base(passed({ expired: true })), opinion(), undefined, 60)
    assert.ok(r.applied)
    assert.deepEqual([r.task.state, r.task.reason, canConfirm(r.task)], ['pending', 'budget_time', false])
  })

  test('de outro comando ou de outra revisão: também não vira "teste passou"', () => {
    for (const c of [passed({ command: 'npm run lint' }), passed({ revision: 0 })]) {
      const r = withOpinion(base(c), opinion(), undefined, 60)
      assert.notEqual(r.task.state, 'test_passed')
      assert.equal(canConfirm(r.task), false)
    }
  })

  test('sem teste nenhum, com comando exigido: pendente pelo teste, não verde', () => {
    const r = withOpinion(base(undefined as any), opinion(), undefined, 60)
    assert.deepEqual([r.task.state, r.task.reason], ['pending', 'check_error'])
  })

  test('controle: teste válido desta versão + parecer que aceita = teste passou, e o cartão confirma', () => {
    const r = withOpinion(base(passed()), opinion(), undefined, 60)
    assert.deepEqual([r.task.state, canConfirm(r.task), taskView(r.task, { hasCheck: true, canAutoCheck: true }).canConfirm], ['test_passed', true, true])
  })

  test('cartão: "conferido pelo app" conta pela evidência observada, não pelo comando configurado', () => {
    const facts = (t: TeamTask) => taskFacts(t).find((f) => f.label === 'Critérios')!
    assert.match(facts(task({ check: passed({ expired: true }) })).value, /^0 de 2 conferido pelo app/)
    assert.match(facts(task({ check: undefined })).value, /^0 de 2 conferido pelo app/)
    assert.match(facts(task({ check: undefined })).detail!, /o app roda o teste · ainda sem resultado válido nesta versão/)
    assert.match(facts(task()).value, /^1 de 2 conferido pelo app/)
    const v = taskView(task({ check: passed({ expired: true }) }), { hasCheck: true, canAutoCheck: true })
    assert.equal(v.canConfirm, canConfirm(task({ check: passed({ expired: true }) })), 'o cartão segue canConfirm')
  })
})

describe('REV-002: vínculo com a configuração efetiva, sem credenciais', () => {
  const conv = makeConv({ panes: [makePane('claude'), makePane('codex')] })

  test('mesmo ID com outra definição pausa; controle sem mudança continua; senha não entra no vínculo', () => {
    const s = makeState({ conversations: [conv] })
    const b = bindingOf(conv, s)
    assert.ok(b.config)
    assert.equal(bindingDrift(b, conv, s.agents, s.connections), null, 'controle positivo')
    const agents = s.agents.map((a) => (a.id === 'codex' ? { ...a, command: 'C:/outro/codex.exe' } : a))
    assert.match(bindingDrift(b, conv, agents, s.connections)!, /definição de um agente ou o destino real da conexão mudou/)
    const ssh: Connection = { id: 'vps', name: 'VPS', kind: 'ssh', host: 'a.example', port: 22, user: 'u', passwordEnc: 'AAA' }
    const c2 = makeConv({ connectionId: 'vps', panes: [makePane('claude'), makePane('codex')] })
    const b2 = bindingOf(c2, { agents: s.agents, connections: [ssh] })
    assert.equal(bindingDrift(b2, c2, s.agents, [{ ...ssh, passwordEnc: 'BBB' }]), null, 'trocar a senha cifrada não é mudança de destino')
    assert.ok(bindingDrift(b2, c2, s.agents, [{ ...ssh, host: 'b.example' }]), 'outro destino real da conexão')
    assert.equal(bindingConfig(c2, s.agents, [ssh]).includes('AAA'), false)
  })

  test('motor: a definição muda enquanto a Equipe espera um lado ocupado: pausa explícita, nada despachado à Equipe', async () => {
    resetApi()
    const pend: { req: any; done: (t: string) => void }[] = []
    respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
    const m = mountEngine(makeState({ profiles: [makeProfile()], conversations: [makeConv({ profileId: 'p1', target: 'team' })] }))
    m.engine.send('c1', 0, 'pergunta solta')
    await tick()
    void m.engine.runTeam('c1', 'objetivo da equipe')
    await tick(20)
    m.update((s) => ({ ...s, agents: s.agents.map((a) => (a.id === 'codex' ? { ...a, args: ['--perigoso'] } : a)) }))
    pend.shift()!.done('resposta')
    await tick(400)
    const tk = m.state().conversations[0].tasks!.at(-1)!
    assert.deepEqual([tk.state, tk.reason], ['pending', 'binding_changed'])
    assert.equal(pend.length, 0, 'nenhuma chamada da Equipe saiu')
    assert.equal(callsTo('run').length, 1)
  })

  test('controle: sem mudança, a Equipe começa normalmente depois do lado ocupado', async () => {
    resetApi()
    const pend: { req: any; done: (t: string) => void }[] = []
    respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
    const m = mountEngine(makeState({ profiles: [makeProfile()], conversations: [makeConv({ profileId: 'p1', target: 'team' })] }))
    m.engine.send('c1', 0, 'pergunta solta')
    await tick()
    void m.engine.runTeam('c1', 'objetivo da equipe')
    await tick(20)
    pend.shift()!.done('resposta')
    await tick(400)
    assert.equal(pend.length, 1)
    assert.match(pend[0].req.prompt, /COORDENADORA/)
  })
})

// ---------- Motor com a ponte simulada: tarefa solo entregue (segunda opinião, fila, recarga) ----------
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 }
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const V1 = (decision: string) => '```review\n' + JSON.stringify({ v: 1, decision, criteria: ['c1', 'check'], findings: [] }) + '\n```'
const soloState = (over: { testTimeoutSec?: number } = {}) => makeState({
  profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 2, ...(over.testTimeoutSec ? { testTimeoutSec: over.testTimeoutSec } : {}) } as any)],
  conversations: [makeConv({ profileId: 'p1', target: 'team', autoReview: false })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)!
function engineMocks(check: (req: any) => unknown = (req) => Promise.resolve({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: req.timeoutSec ?? 600, candidate: req.expect })) {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(mkCand()))
  respond('checkRun', check as any)
}
async function soloDelivered(over: { testTimeoutSec?: number } = {}) {
  const m = mountEngine(soloState(over))
  m.engine.runTeam('c1', 'somar')
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  return m
}

describe('REV-003 no motor: "Rodar teste" usa o limite congelado', () => {
  test('tarefa com 5 s; perfil passa a 600 s com outra autorização: o pedido vai com a autorização e os 5 s da tarefa', async () => {
    engineMocks((req) => Promise.resolve({ status: 'unknown', reason: 'error', detail: 'não iniciou', command: 'npm test', cwd: req.cwd }))
    const m = await soloDelivered({ testTimeoutSec: 5 })
    const id = taskOf(m.state()).id
    assert.equal(taskOf(m.state()).config.timeoutSec, 5)
    m.update((s) => ({ ...s, profiles: s.profiles.map((p) => ({ ...p, testTimeoutSec: 600, checkAuthId: 'auth600' } as any)) }))
    await m.engine.runTaskCheck('c1', id)
    const req = callsTo('checkRun').at(-1)![0]
    assert.deepEqual([req.authId, req.timeoutSec], ['auth1', 5])
    assert.deepEqual([req.task?.id, req.task?.revision, typeof req.task?.attempt], [id, 1, 'string'], 'o main controla a tentativa da tarefa')
  })
})

describe('REV-002 no motor: autoria da segunda opinião', () => {
  test('a coordenadora troca durante a leitura do candidato: nada é enviado e nada é atribuído', async () => {
    engineMocks()
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    let release!: () => void
    respond('gitCandidate', () => new Promise((res) => { release = () => res(mkCand()) }) as any)
    const asked = m.engine.askOpinion('c1', id, true)
    await tick()
    m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, panes: [{ ...c.panes[0], agentId: 'gemini' }, c.panes[1]] as typeof c.panes })) }))
    release()
    assert.equal(await asked, 'refused')
    assert.equal(pend.length, 0, 'nenhum pedido saiu')
    assert.equal(taskOf(m.state()).review, undefined)
  })

  test('controle: sem troca, o parecer é do agente que recebeu o pedido', async () => {
    engineMocks()
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    const asked = m.engine.askOpinion('c1', id, true)
    await tick()
    assert.equal(pend[0].req.agent.id, 'claude')
    pend.shift()!.done(V1('accept'))
    assert.equal(await asked, 'done')
    assert.equal(taskOf(m.state()).review?.by, 'Claude CLI')
  })
})

describe('REV-005: a sessão nova da segunda opinião recebe só o pacote dela', () => {
  test('fila, anexos, repasse e sessão do painel ficam para o fluxo normal, entregues uma vez depois', async () => {
    engineMocks()
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    // Antes do pedido: uma mensagem da pessoa na fila do lado da coordenadora (com anexo), um repasse pendente e a sessão
    // normal do painel. Na versão anterior, a sessão nova consumia a fila e levava os anexos dela.
    const queued = { id: 'q1', from: 'user' as const, agent: 'Claude CLI', ts: 3, status: 'queued' as const, parts: [{ k: 'text' as const, text: 'nota sintética da pessoa' }], files: ['C:/anexos/print.png'] }
    m.update((s) => ({ ...s, conversations: s.conversations.map((c) => ({ ...c, panes: [{ ...c.panes[0], sessionId: 'sess-normal', sessionKey: `local|claude|${c.path}`,
      handoff: { from: 'Gemini CLI', recent: 'Usuário: contexto anterior' }, messages: [...c.panes[0].messages, queued] }, c.panes[1]] as typeof c.panes })) }))
    const asked = m.engine.askOpinion('c1', id, true)
    await tick()
    assert.equal(m.state().conversations[0].panes[0].messages.find((x) => x.id === 'q1')?.status, 'queued', 'a fila continua')
    const review = pend[0].req
    assert.match(review.prompt, /SEGUNDA OPINIÃO/)
    assert.doesNotMatch(review.prompt, /nota sintética|contexto anterior/)
    assert.deepEqual([review.sessionId, review.attachments], [undefined, undefined])
    assert.ok(m.state().conversations[0].panes[0].handoff, 'o repasse não foi consumido pela sessão nova')
    pend.shift()!.done(V1('accept'))
    assert.equal(await asked, 'done')
    await tick(20)
    const normal = pend.filter((p) => /nota sintética/.test(p.req.prompt))
    assert.equal(normal.length, 1, 'entregue uma vez, depois, pelo fluxo normal')
    assert.deepEqual([normal[0].req.sessionId, normal[0].req.attachments], ['sess-normal', ['C:/anexos/print.png']])
    assert.match(normal[0].req.prompt, /contexto anterior/, 'o repasse vai com a mensagem normal')
    assert.equal(m.state().conversations[0].panes[0].handoff, undefined)
  })
})

describe('REV-006: teste em andamento sobrevive à recarga da tela', () => {
  test('registro do main: junta o pedido repetido, devolve a mesma tentativa e deixa uma tentativa nova depois do fim', async () => {
    const runs = new CheckRuns()
    let execs = 0, release!: (r: CheckRunResult) => void
    const exec = () => { execs++; return new Promise<CheckRunResult>((res) => { release = res }) }
    const ref = { id: 'tk1', revision: 1, attempt: 'a1' }
    const p1 = runs.run(ref, 'd1', exec)
    const p2 = runs.run({ ...ref, attempt: 'a2' }, 'd1', exec)
    assert.equal(execs, 1, 'nunca dois processos do mesmo teste')
    assert.deepEqual(runs.active().map((i) => [i.task.attempt, i.running]), [['a1', true]])
    release({ status: 'passed', exitCode: 0 })
    const [r1, r2] = await Promise.all([p1, p2])
    assert.deepEqual([r1.status, r1.joined, r2.status, r2.joined], ['passed', undefined, 'passed', true])
    assert.equal((await runs.run(ref, 'd1', exec)).joined, true, 'a mesma tentativa não roda de novo')
    assert.equal(execs, 1)
    void runs.run({ ...ref, attempt: 'a3' }, 'd1', exec)
    assert.equal(execs, 2, 'tentativa nova depois do fim roda')
    assert.equal(runs.attach('tk1', 9), null)
    assert.equal(isCheckTaskRef({ id: 'tk1', revision: -1, attempt: 'a' }), false)
    assert.equal(PAYLOADS['check:run']([{ authId: 'x', cwd: 'C:/p', task: { id: 'tk1', revision: 1, attempt: 'a' } }]), true)
    assert.equal(PAYLOADS['check:run']([{ authId: 'x', cwd: 'C:/p', task: { id: 'tk1' } }]), false)
    assert.equal(PAYLOADS['check:attach'](['tk1', 1]), true)
  })

  test('motor: a tela recarrega com o teste rodando; a nova bloqueia outro "Rodar teste", recupera o resultado uma vez e permite tentativa posterior', async () => {
    const runs = new CheckRuns()
    let release!: () => void
    let execs = 0
    engineMocks((req) => runs.run(req.task, req.expect, () => { execs++; return new Promise<CheckRunResult>((res) => {
      release = () => res({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: req.timeoutSec ?? 600, candidate: req.expect })
    }) }))
    respond('checkActive', () => Promise.resolve(runs.active()))
    respond('checkAttach', (id: string, rev: number) => runs.attach(id, rev))
    const a = mountEngine(soloState())
    a.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    assert.equal(execs, 1, 'o teste do ciclo está rodando no main')
    respond('agentActive', () => Promise.resolve([]))
    const b = mountEngine(JSON.parse(JSON.stringify(a.state())))
    const id = taskOf(b.state()).id
    const resumed = b.engine.resume()
    await tick()
    assert.equal(await b.engine.runTaskCheck('c1', id), undefined)
    assert.equal(execs, 1, 'a tela nova não abre outro processo enquanto o teste roda')
    release()
    await resumed
    await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.check?.attempt, tk.check?.candidate], ['passed', runs.active()[0].task.attempt, 'd1'])
    assert.equal(canConfirm(tk), true)
    await b.engine.resume()
    assert.equal(b.engine.eventsOf(id).filter((e) => e.type === 'later_check').length, 1, 'recuperado uma vez só')
    void b.engine.runTaskCheck('c1', id)   // fica rodando (o processo simulado não termina): só conta o pedido
    await tick(20)
    assert.equal(execs, 2, 'tentativa legítima depois da reconciliação continua possível')
  })
})

// ---------- Segunda rodada ----------
describe('2ª rodada · check-runs.ts sem propriedades de parâmetro', () => {
  test('os campos recebem os valores do construtor (guarda os mais recentes e usa o relógio dado)', async () => {
    const runs = new CheckRuns(1, () => 7)
    // A poda acontece quando entra uma tentativa nova: com keep = 1, ao entrar a terceira sai a mais antiga terminada.
    for (const attempt of ['a1', 'a2', 'a3']) await runs.run({ id: `tk-${attempt}`, revision: 1, attempt }, undefined, () => Promise.resolve({ status: 'passed' }))
    assert.deepEqual(runs.active().map((i) => [i.task.id, i.startedAt, i.endedAt]), [['tk-a2', 7, 7], ['tk-a3', 7, 7]], 'keep = 1, now = 7')
  })
})

describe('2ª rodada · REV-001: confirmação ligada à evidência do candidato atual', () => {
  const cur = () => task({ state: 'test_passed', check: passed() })
  test('candidato válido testado: só o digest atual confirma; ausente ou divergente é recusado (função e redutor)', () => {
    const { confirmTask } = acceptance
    assert.equal(confirmTask(cur(), 1, 9, 'd1').applied, true, 'controle positivo')
    assert.equal(confirmTask(cur(), 1, 9).applied, false, 'sem evidência')
    assert.equal(confirmTask(cur(), 1, 9, 'd2').applied, false, 'evidência de outra versão')
    assert.deepEqual([ev(cur(), { type: 'confirm', revision: 1 }).problem, ev(cur(), { type: 'confirm', revision: 1, candidate: 'd2' }).problem], ['refused', 'refused'])
    assert.equal(ev(cur(), { type: 'confirm', revision: 1, candidate: 'd1' }).task!.confirmation?.candidate, 'd1')
  })
  test('legado suportado: tarefa sem candidato (sem git) ou com a pasta ilegível confirma sem digest', () => {
    const { confirmTask } = acceptance
    assert.equal(confirmTask(task({ candidate: undefined, check: passed({ candidate: undefined }) }), 1, 9).applied, true)
    const unreadable = task({ config: { command: '', timeoutSec: 600, maxRounds: 2 }, state: 'delivered', check: undefined, candidate: summarize(mkCand({ ok: false, digest: '' })) })
    assert.equal(confirmTask(unreadable, 1, 9).applied, true)
  })
})

describe('2ª rodada · REV-006: recuperação do teste pedido pelo cartão', () => {
  /** Tarefa solo com o teste do ciclo sem resultado; a pessoa pede "Rodar teste" e o teste fica rodando no main. */
  async function laterCheckInFlight() {
    const runs = new CheckRuns()
    const st = { phase: 0, execs: 0, stopId: undefined as string | undefined, release: (_s: 'passed' | 'failed') => {} }
    engineMocks((req) => {
      if (st.phase === 0) return Promise.resolve({ status: 'unknown', reason: 'error', detail: 'não iniciou', command: 'npm test', cwd: req.cwd })
      st.stopId = req.stopId
      return runs.run(req.task, req.expect, () => { st.execs++; return new Promise<CheckRunResult>((res) => {
        st.release = (s) => res({ status: s, exitCode: s === 'passed' ? 0 : 1, durationMs: 1, output: s, command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
      }) }, req.stopId)
    })
    const a = await soloDelivered()
    const id = taskOf(a.state()).id
    assert.deepEqual([taskOf(a.state()).state, taskOf(a.state()).reason], ['pending', 'check_error'])
    st.phase = 1
    void a.engine.runTaskCheck('c1', id)
    await tick(20)
    assert.equal(st.execs, 1)
    assert.equal(taskOf(a.state()).pendingCheck?.revision, 1, 'a tentativa fica registrada na tarefa')
    respond('agentActive', () => Promise.resolve([]))
    respond('checkActive', () => Promise.resolve(runs.active()))
    respond('checkAttach', (tid: string, rev: number) => runs.attach(tid, rev))
    return { st, id, b: mountEngine(JSON.parse(JSON.stringify(a.state()))) }
  }

  test('a leitura inicial do Git começa antes da recuperação: o resultado entra no cartão exatamente uma vez', async () => {
    const { st, id, b } = await laterCheckInFlight()
    let releaseGit!: () => void
    // Só a leitura inicial espera; a reconferência da recuperação (rodada final) responde na hora.
    let reads = 0
    respond('gitCandidate', () => (++reads === 1 ? new Promise((res) => { releaseGit = () => res(mkCand()) }) : Promise.resolve(mkCand())) as any)
    const opening = b.engine.recheckTask('c1')
    const resumed = b.engine.resume()
    await tick()
    st.release('passed')
    await tick(10)
    if (releaseGit) releaseGit()
    await Promise.all([opening, resumed])
    await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.pendingCheck, canConfirm(tk)], ['passed', undefined, true])
    await b.engine.resume()
    assert.equal(b.engine.eventsOf(id).filter((e) => e.type === 'later_check').length, 1)
    assert.equal(st.execs, 1, 'sem nova execução')
  })

  test('Parar na tela recarregada alcança o processo recuperado; o resultado que chega depois não libera Confirmar', async () => {
    const { st, b } = await laterCheckInFlight()
    const stops: string[] = []
    respond('stopShell', (sid: string) => { stops.push(sid); return Promise.resolve() })
    const resumed = b.engine.resume()
    await tick()
    b.engine.stop('c1')
    assert.deepEqual(stops, [st.stopId], 'o mesmo identificador de parada do processo em voo')
    st.release('passed')   // o processo terminou mesmo assim
    await resumed
    await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, canConfirm(tk), acceptance.checkable(tk)], ['unknown', false, true], 'desconhecido; rodar de novo é decisão da pessoa')
  })

  test('3ª rodada · "Rodar teste" e Confirmar pedidos no meio da descoberta esperam a reconciliação; nenhum pedido concorrente sai', async () => {
    const { st, id, b } = await laterCheckInFlight()
    const before = callsTo('checkRun').length
    const resumed = b.engine.resume()
    const asked = b.engine.runTaskCheck('c1', id)   // antes de a descoberta terminar
    const confirmed = b.engine.confirm('c1', id, 1)
    await tick(10)
    assert.equal(callsTo('checkRun').length, before, 'nenhum pedido novo enquanto a tentativa recuperada não reconcilia')
    assert.equal(await confirmed, null, 'nada é confirmado com a recuperação em andamento')
    st.release('passed')
    await resumed; await asked; await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.pendingCheck, b.engine.eventsOf(id).filter((e) => e.type === 'later_check').length], ['passed', undefined, 1])
    assert.equal(st.execs, 1)
  })

  test('4ª rodada · consulta indisponível: tentativa inconclusiva; um pedido novo que encontra a antiga rodando não herda a prova dela', async () => {
    const { st, id, b } = await laterCheckInFlight()
    const x = taskOf(b.state()).pendingCheck!.attempt
    respond('checkActive', () => Promise.reject(new Error('indisponível')) as any)
    await b.engine.resume()
    let tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.check?.attempt, tk.pendingCheck, canConfirm(tk)], ['unknown', x, undefined, false], 'inconclusivo, com a identidade de X')
    const asked = b.engine.runTaskCheck('c1', id)   // pedido Y; o main ainda roda X e junta os dois
    await tick(10)
    assert.equal(st.execs, 1, 'um processo só')
    st.release('passed')
    await asked; await tick(10)
    tk = taskOf(b.state())
    assert.notEqual(tk.check?.attempt, x)
    assert.deepEqual([tk.check?.status, tk.pendingCheck, canConfirm(tk)], ['unknown', undefined, false], 'o verde de X não vira prova de Y')
    assert.match(tk.check?.detail ?? '', /não vale como prova para este pedido/)
  })

  test('4ª rodada · controle de um recibo: depois da descoberta, o clique que esperava não duplica a tentativa já terminada', async () => {
    const { st, id, b } = await laterCheckInFlight()
    st.release('passed')              // X termina enquanto a tela recarrega
    await tick(5)
    const resumed = b.engine.resume()
    const asked = b.engine.runTaskCheck('c1', id)
    await resumed; await asked; await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, canConfirm(tk), b.engine.eventsOf(id).filter((e) => e.type === 'later_check').length], ['passed', true, 1])
    assert.equal(callsTo('checkRun').length, 2, 'só o teste do ciclo e o pedido X: o clique não abriu outro')
  })

  test('reinício completo: o main não conhece a tentativa; o teste fica explicitamente desconhecido, sem nova execução', async () => {
    const { st, b } = await laterCheckInFlight()
    respond('checkActive', () => Promise.resolve([]))
    await b.engine.resume()
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.pendingCheck, canConfirm(tk)], ['unknown', undefined, false])
    assert.match(tk.check?.detail ?? '', /reiniciou durante o teste/)
    assert.equal(st.execs, 1)
    assert.equal(callsTo('checkRun').length, 2, 'só o teste do ciclo e o pedido da pessoa; nada repetido')
  })
})

// ---------- Terceira rodada ----------
describe('3ª rodada · item 1: identidade da tentativa e descoberta depois da recarga', () => {
  test('prova antiga nunca vai para o pedido mais novo, nem depois de trocar e restaurar o teste exigido', () => {
    let t = ev(task({ state: 'pending', reason: 'check_error', check: undefined }), { type: 'check_started', revision: 1, attempt: 'X', criterion: 0 }).task!
    assert.deepEqual(t.pendingCheck && [t.pendingCheck.attempt, t.pendingCheck.criterion], ['X', 0], 'a tentativa guarda o critério')
    assert.equal(canConfirm(t), false, 'com pedido pendente, nada confirma')
    t = ev(t, { type: 'criterion', revision: 1, command: 'npm run lint', timeoutSec: 600 }, 21).task!
    t = ev(t, { type: 'criterion', revision: 1, command: 'npm test', timeoutSec: 600 }, 22).task!
    // 4ª rodada: o recibo obsoleto da própria tentativa pendente é consumido (histórico), sem virar prova; de novo, recusado.
    const old = ev(t, { type: 'later_check', revision: 1, check: passed({ attempt: 'X', at: 30 }) }, 30)
    assert.ok(old.ok, 'X foi pedido antes das trocas: a pendência fecha')
    assert.deepEqual([old.task!.pendingCheck, old.task!.check, old.task!.supersededChecks?.at(-1)?.attempt, canConfirm(old.task!)], [undefined, undefined, 'X', false])
    assert.equal(ev(old.task!, { type: 'later_check', revision: 1, check: passed({ attempt: 'X', at: 30 }) }, 31).problem, 'refused', 'idempotente')
    t = ev(old.task!, { type: 'check_started', revision: 1, attempt: 'Y', criterion: 2 }, 31).task!
    assert.equal(ev(t, { type: 'later_check', revision: 1, check: passed({ attempt: 'X', criterion: 2, at: 32 }) }, 32).problem, 'refused', 'resultado de X não vai para o pedido Y')
    const y = ev(t, { type: 'later_check', revision: 1, check: passed({ attempt: 'Y', criterion: 2, at: 33 }) }, 33)
    assert.ok(y.ok)
    assert.deepEqual([y.task!.pendingCheck, canConfirm(y.task!)], [undefined, true], 'controle: a tentativa legítima nova confirma')
  })

})

describe('3ª rodada · item 2: migração defensiva do vínculo', () => {
  test('vínculo legado incompleto: o histórico abre, mas continuar pede reconciliação; o completo é preservado', () => {
    const partial = { coordinator: 0, agents: ['claude'] } as any
    const t = task({ state: 'pending', reason: 'round_limit', check: passed({ status: 'failed', exitCode: 1, output: 'FAIL' } as any), bind: partial })
    assert.equal(taskView(t, { hasCheck: true, canAutoCheck: true }).reconcile, true)
    const full = { coordinator: 0 as const, agents: ['claude', 'codex'] as [string, string], connectionId: 'local', cwds: ['C:/proj', 'C:/proj'] as [string, string], config: 'cfg1' }
    const fixed = acceptance.withBinding(t, full, 50)
    assert.deepEqual([fixed.applied, fixed.task.bind], [true, full], 'a reconciliação grava o vínculo completo')
    assert.equal(acceptance.withBinding(fixed.task, { ...full, cwds: ['C:/outra', 'C:/outra'] }, 51).applied, false, 'vínculo completo não é substituído')
    assert.equal(taskView(fixed.task, { hasCheck: true, canAutoCheck: true }).reconcile, false)
  })

  test('4ª rodada · vínculo legado completo, mas sem bind.config: legível, sem rodada nova até a reconciliação', () => {
    const noConfig = { coordinator: 0 as const, agents: ['claude', 'codex'] as [string, string], connectionId: 'local', cwds: ['C:/proj', 'C:/proj'] as [string, string] }
    const t = task({ state: 'pending', reason: 'round_limit', check: passed({ status: 'failed', exitCode: 1, output: 'FAIL' } as any), bind: noConfig })
    assert.equal(acceptance.isBinding(t.bind), true, 'continua legível')
    assert.equal(acceptance.isProvenBinding(t.bind), false, 'não comprova a configuração')
    assert.equal(taskView(t, { hasCheck: true, canAutoCheck: true }).reconcile, true)
    const fixed = acceptance.withBinding(t, { ...noConfig, config: 'cfg1' }, 50)
    assert.deepEqual([fixed.applied, fixed.task.bind?.config, taskView(fixed.task, { hasCheck: true, canAutoCheck: true }).reconcile], [true, 'cfg1', false])
  })

  test('4ª rodada · motor: tarefa com vínculo sem config não despacha rodada nova sem reconciliar', async () => {
    engineMocks((req) => Promise.resolve({ status: 'failed', exitCode: 1, durationMs: 1, output: 'FAIL', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect }))
    const m = await soloDelivered()
    const id = taskOf(m.state()).id
    // Histórico gravado antes da assinatura: o mesmo vínculo, sem config (o app reabre a partir do que foi salvo).
    const saved = JSON.parse(JSON.stringify(m.state()))
    for (const x of saved.conversations[0].tasks) delete x.bind.config
    const b = mountEngine(saved)
    const before = pend.length
    assert.equal(await b.engine.continueTask('c1', id, acceptance.correctionsFor(taskOf(b.state()))), null)
    assert.equal(pend.length, before, 'nada despachado')
    assert.equal(taskOf(b.state()).bind?.connectionId, 'local', 'o histórico continua legível')
  })
})

describe('3ª rodada · item 4: reinício com critério adotado por troca', () => {
  test('tentativa irrecuperável depois de troca do comando: desconhecida, sem confirmação nem repetição', () => {
    let t = ev(task({ state: 'pending', reason: 'check_error', check: undefined, config: { command: 'npm test', timeoutSec: 600, maxRounds: 2 } }),
      { type: 'criterion', revision: 1, command: 'npm run lint', timeoutSec: 600 }).task!
    t = ev(t, { type: 'check_started', revision: 1, attempt: 'Z', criterion: 1 }, 21).task!
    const unknown = { status: 'unknown' as const, reason: 'error' as const, origin: 'host' as const, revision: 1, command: 'npm run lint', detail: 'O app reiniciou durante o teste; o resultado é desconhecido. Nada foi rodado de novo.', later: true, attempt: 'Z', criterion: 1, at: 40 }
    const r = ev(t, { type: 'later_check', revision: 1, check: unknown }, 40)
    assert.ok(r.ok)
    assert.deepEqual([r.task!.check?.status, r.task!.pendingCheck, canConfirm(r.task!), r.task!.state], ['unknown', undefined, false, 'pending'])
  })
})

describe('3ª rodada · itens 5, 6 e 8: atividade, prazo efetivo e autoria no balão', () => {
  test('atividade: recibo de candidato anterior aparece como tal, sem sucesso; o que vale mostra sucesso', async () => {
    const { checkNoteFor } = await import('../src/renderer/src/engine.ts')
    assert.deepEqual(checkNoteFor(passed(), task()), { ok: true })
    assert.deepEqual(checkNoteFor(passed({ candidate: 'd0' }), task()), { ok: undefined, suffix: '(versão anterior; não vale para a versão atual)' })
    assert.deepEqual(checkNoteFor(passed({ expired: true }), task()), { ok: undefined, suffix: '(não vale para a versão atual)' })
    assert.deepEqual(checkNoteFor(passed({ status: 'failed', exitCode: 1 } as any), task()), { ok: false })
  })

  test('relógio sintético: vale a hora em que o verificador terminou, não a chegada depois da leitura do Git', () => {
    const { checkExpired } = acceptance
    assert.equal(checkExpired({ status: 'passed', endedAt: 999 }, 1000, 1500), false, 'terminou antes do prazo; a leitura do Git acabou depois')
    assert.equal(checkExpired({ status: 'passed', endedAt: 1000 }, 1000, 1000), true)
    assert.equal(checkExpired({ status: 'passed' }, 1000, 1500), true, 'sem a hora do verificador, vale a chegada')
    assert.equal(checkExpired({ status: 'unknown' }, 1000, 1500), false)
  })

  test('parecer depois do prazo efetivo não muda a decisão; esperas autorizadas estendem o prazo', () => {
    const op = { status: 'valid' as const, protocol: 'v1' as const, decision: 'accept' as const, findings: [], evidence: [], criteria: ['c1', 'check'], revision: 1, by: 'Claude CLI', candidate: 'd1' }
    const base = task({ state: 'pending', reason: 'budget_time', check: passed(), review: undefined, budget: { maxCalls: 5, totalMs: 1000, deadlineAt: 2000 }, calls: [] })
    assert.equal(withOpinion(base, { ...op, at: 2000 }, undefined, 2100).applied, false, 'terminou no prazo-limite: não vale')
    assert.equal(withOpinion(base, { ...op, at: 1999 }, undefined, 2100).applied, true, 'controle: dentro do prazo')
    const waited = { ...base, calls: [{ startedAt: 1500, waitMs: 800 } as any] }
    assert.equal(withOpinion(waited, { ...op, at: 2500 }, undefined, 2600).applied, true, 'a espera autorizada por permissão conta')
  })

  test('main: endedAt vem do relógio no fim do verificador', { skip: process.platform !== 'win32' && 'executor real só no Windows' }, async () => {
    const dir = freshDir()
    const store = new CheckAuthStore(undefined, 'win32')
    const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
    const auth = store.authorize({ profileId: 'p1', connection: local, path: dir, command: 'node -e "process.exit(0)"', timeoutSec: 60 })
    assert.ok(auth.ok)
    const r = await runAuthorizedCheck(store, { authId: (auth as { authId: string }).authId, cwd: dir }, { platform: 'win32', now: () => 123 })
    assert.deepEqual([r.status, r.endedAt], ['passed', 123])
  })

  test('balão do chat: autoria gravada diferente da coluna, rótulo neutro no legado, nada quando é a mesma', async () => {
    const { bubbleAuthor, checkRunning } = await import('../src/renderer/src/engine.ts')
    assert.equal(bubbleAuthor({ from: 'agent', agent: 'Codex' }, 'Gemini CLI'), 'Codex')
    assert.equal(bubbleAuthor({ from: 'agent' }, 'Gemini CLI'), 'Agente (autor não registrado)')
    assert.equal(bubbleAuthor({ from: 'agent', agent: 'Gemini CLI' }, 'Gemini CLI'), null)
    assert.equal(bubbleAuthor({ from: 'user' }, 'Gemini CLI'), null)
    // Item 3 (decisão por trás do Parar/Esc no Composer): teste manual ou recuperado rodando, sem agente ativo.
    assert.equal(checkRunning({ tasks: [task()] }, { tk1: true }), true)
    assert.equal(checkRunning({ tasks: [task()] }, {}), false)
  })
})

// ---------- Quarta rodada ----------
describe('4ª rodada · prazo da revisão automática, Esc e Parar na conferência do Git', () => {
  const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
  const teamState = () => makeState({ profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 2, teamMinutes: 1 } as any)],
    conversations: [makeConv({ profileId: 'p1', target: 'team' })] })
  async function untilReview(t: any) {   // contexto do node:test (t.mock.method para o relógio sintético)
    const clock = { now: 1_000_000 }
    t.mock.method(Date, 'now', () => clock.now)
    engineMocks()
    const m = mountEngine(teamState())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    assert.match(pend[0].req.prompt, /Revise o trabalho/)
    return { m, clock }
  }

  // Contrato (protocolo 07, handoff 14, acceptance.ts canConfirm, post-004-budget): o teste obrigatório passou no prazo,
  // nesta versão; o parecer automático tardio é descartado. A tarefa fica pendente por tempo, nada é confirmado
  // automaticamente, e a pessoa pode decidir com um clique, uma vez, vinculado à versão atual.
  async function lateReview(t: any) {
    const r = await untilReview(t)
    r.clock.now += 61_000        // o prazo total da tarefa (1 min) passou antes de a resposta terminar
    pend.shift()!.done(V1('accept'))
    await tick(30)
    return r
  }

  test('relógio sintético: parecer automático tardio descartado; pendente por tempo, sem confirmação automática; uma confirmação humana na versão atual', async (t) => {
    const { m } = await lateReview(t)
    const tk = taskOf(m.state())
    const id = tk.id
    assert.deepEqual([tk.state, tk.reason, tk.review, tk.confirmation], ['pending', 'budget_time', undefined, undefined], 'o parecer tardio não entra e nada é confirmado sozinho')
    assert.deepEqual([tk.check?.status, tk.check?.expired, tk.check?.candidate], ['passed', undefined, 'd1'], 'o teste obrigatório passou no prazo, nesta versão')
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 0)
    assert.equal(canConfirm(tk), true, 'cabe a decisão humana explícita')
    assert.equal(await m.engine.confirm('c1', id, 1), 'confirmed', 'clique da pessoa')
    const done = taskOf(m.state())
    assert.deepEqual([done.confirmation?.by, done.confirmation?.candidate, done.confirmation?.from], ['human', 'd1', 'pending'])
    assert.equal(await m.engine.confirm('c1', id, 1), null, 'uma vez só')
    assert.equal(m.engine.eventsOf(id).filter((e) => e.type === 'confirm').length, 1)
  })

  test('controle negativo: com o parecer tardio descartado, a pasta mudou antes do clique; nada é confirmado', async (t) => {
    const { m } = await lateReview(t)
    const id = taskOf(m.state()).id
    respond('gitCandidate', () => Promise.resolve(mkCand({ digest: 'd2' })))
    assert.equal(await m.engine.confirm('c1', id, 1), 'changed')
    const tk = taskOf(m.state())
    assert.deepEqual([tk.confirmation, tk.reason, tk.candidate?.digest, canConfirm(tk)], [undefined, 'candidate_changed', 'd2', false])
  })

  test('controle negativo: com o parecer tardio descartado, teste obrigatório vencido ou de outro comando não deixa confirmar', async (t) => {
    const { m } = await lateReview(t)
    const tk = taskOf(m.state())
    for (const check of [{ ...tk.check!, expired: true }, { ...tk.check!, command: 'npm run lint' }]) {
      const x = { ...tk, check }
      assert.equal(canConfirm(x), false)
      assert.equal(acceptance.confirmTask(x, 1, Date.now(), 'd1').applied, false)
    }
  })

  test('controle: dentro do prazo, a revisão automática decide normalmente', async (t) => {
    const { m, clock } = await untilReview(t)
    clock.now += 1_000
    pend.shift()!.done(V1('accept'))
    await tick(30)
    assert.equal(taskOf(m.state()).state, 'test_passed')
  })

  test('Esc da janela: para o teste fora de campos e diálogos; não interfere em quem já tratou a tecla', async () => {
    const { shouldStopOnEscape } = await import('../src/renderer/src/engine.ts')
    const doc = (dialog: boolean) => ({ querySelector: () => (dialog ? {} : null) })
    const key = (over: object = {}) => ({ key: 'Escape', defaultPrevented: false, isComposing: false, target: { tagName: 'BUTTON' }, ...over })
    assert.equal(shouldStopOnEscape(key(), doc(false)), true, 'foco no botão "Rodar teste" do cartão')
    assert.equal(shouldStopOnEscape(key({ defaultPrevented: true }), doc(false)), false, 'o Composer já tratou')
    assert.equal(shouldStopOnEscape(key(), doc(true)), false, 'diálogo aberto')
    assert.equal(shouldStopOnEscape(key({ target: { tagName: 'INPUT' } }), doc(false)), false, 'campo de busca')
    assert.equal(shouldStopOnEscape(key({ key: 'Enter' }), doc(false)), false)
  })

  test('main: Parar aceito durante a conferência do Git, depois do processo, não vira teste verde', { skip: process.platform !== 'win32' && 'executor real só no Windows' }, async () => {
    const dir = freshDir()
    const store = new CheckAuthStore(undefined, 'win32')
    const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
    const auth = store.authorize({ profileId: 'p1', connection: local, path: dir, command: 'node -e "process.exit(0)"', timeoutSec: 60 })
    assert.ok(auth.ok)
    let kill: (() => void) | undefined, reads = 0
    const bind = async () => { if (++reads === 2) kill?.(); return 'd1' }   // a segunda leitura é a conferência depois do processo
    const r = await runAuthorizedCheck(store, { authId: (auth as { authId: string }).authId, cwd: dir, expect: 'd1' }, { platform: 'win32', bind, onKill: (k) => { kill = k } })
    assert.equal(r.status, 'unknown')
    assert.match(r.detail ?? '', /conferência do Git/)
    // Controle: sem Parar, o mesmo teste passa e fica preso ao candidato.
    reads = 0; kill = undefined
    const ok = await runAuthorizedCheck(store, { authId: (auth as { authId: string }).authId, cwd: dir, expect: 'd1' }, { platform: 'win32', bind: async () => 'd1' })
    assert.deepEqual([ok.status, ok.candidate], ['passed', 'd1'])
  })
})

// ---------- Rodada final ----------
describe('Rodada final · recibo recuperado do ciclo, Parar na leitura do Git e Esc em diálogo', () => {
  /** Tarefa solo cujo teste do ciclo segue rodando no main quando a tela recarrega (pasta em d1 até então). */
  async function loopCheckInFlight() {
    const runs = new CheckRuns()
    const st = { execs: 0, release: () => {} }
    engineMocks((req) => runs.run(req.task, req.expect, () => { st.execs++; return new Promise<CheckRunResult>((res) => {
      st.release = () => res({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    }) }, req.stopId))
    const a = mountEngine(soloState())
    a.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    assert.equal(st.execs, 1)
    respond('agentActive', () => Promise.resolve([]))
    respond('checkActive', () => Promise.resolve(runs.active()))
    respond('checkAttach', (tid: string, rev: number) => runs.attach(tid, rev))
    const saved = JSON.stringify(a.state())
    return { st, runs, saved, b: mountEngine(JSON.parse(saved)) }
  }
  const checkNotes = (s: AppState) => s.conversations[0].panes.flatMap((p) => p.messages).flatMap((x) => x.parts).filter((p) => p.k === 'check') as any[]

  test('item 1: a pasta foi a d2 durante a recarga; o recibo de d1 fica como evidência anterior, uma vez, sem confirmação e com novo teste possível', async () => {
    const { st, b } = await loopCheckInFlight()
    respond('gitCandidate', () => Promise.resolve(mkCand({ digest: 'd2' })))
    const resumed = b.engine.resume()
    await tick()
    st.release()
    await resumed; await tick(20)
    let tk = taskOf(b.state())
    assert.deepEqual([tk.state, tk.reason, tk.candidate?.digest, tk.check, tk.supersededChecks?.length, canConfirm(tk), acceptance.checkable(tk)],
      ['pending', 'candidate_changed', 'd2', undefined, 1, false, true])
    const notes = checkNotes(b.state())
    assert.equal(notes.filter((n) => /versão anterior/.test(n.title)).length, 1, 'rotulado como evidência anterior, uma vez')
    assert.equal(notes.some((n) => n.ok === true), false, 'nunca como sucesso')
    await b.engine.resume()
    tk = taskOf(b.state())
    assert.equal(tk.supersededChecks?.length, 1, 'não é consumido de novo')
    const before = callsTo('checkRun').length
    void b.engine.runTaskCheck('c1', tk.id)
    await tick(20)
    assert.equal(callsTo('checkRun').length, before + 1, 'novo teste permitido')
  })

  test('item 2: Parar enquanto o resultado recuperado espera a leitura do Git encerra a tentativa; nada fica verde nem confirmável, mesmo após nova recarga', async () => {
    const { st, b } = await loopCheckInFlight()
    st.release()               // o teste já terminou no main; a tela recarregada só vai ler o resultado
    await tick(5)
    let releaseGit!: () => void
    respond('gitCandidate', () => new Promise((res) => { releaseGit = () => res(mkCand()) }) as any)
    const stops: string[] = []
    respond('stopShell', (sid: string) => { stops.push(sid); return Promise.resolve() })
    const resumed = b.engine.resume()
    await tick(10)
    // (O harness renderiza o hook uma vez, então laterChecks não é observável aqui; o Parar é o mesmo engine.stop do Composer.)
    b.engine.stop('c1')
    assert.equal(stops.length, 1, 'o clique gera um pedido de parada')
    assert.match(stops[0], /^recuperado:/, 'identificador desta recuperação (o processo do main já terminou)')
    let tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, canConfirm(tk)], ['unknown', false], 'a tentativa fica parada na hora')
    releaseGit()
    await resumed; await tick(20)
    tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, canConfirm(tk)], ['unknown', false], 'o resultado que chegou depois não reabre a tentativa')
    // Outra recarga: o main ainda guarda o resultado verde, mas a tarefa já registrou a tentativa como parada.
    const c = mountEngine(JSON.parse(JSON.stringify(b.state())))
    respond('gitCandidate', () => Promise.resolve(mkCand()))
    await c.engine.resume()
    tk = taskOf(c.state())
    assert.deepEqual([tk.check?.status, canConfirm(tk)], ['unknown', false])
  })

  test('item 2 · controle: sem Parar, o mesmo resultado recuperado na mesma versão vale e confirma com o clique', async () => {
    const { st, b } = await loopCheckInFlight()
    st.release()
    await tick(5)
    respond('gitCandidate', () => Promise.resolve(mkCand()))
    await b.engine.resume(); await tick(20)
    const tk = taskOf(b.state())
    assert.deepEqual([tk.check?.status, tk.check?.candidate, canConfirm(tk)], ['passed', 'd1', true])
  })

  test('item 3: Esc nascido em Configurações (diálogo já removido pelo React) ou num menu só fecha; fora deles, para o teste', async () => {
    const { shouldStopOnEscape } = await import('../src/renderer/src/engine.ts')
    const noOverlay = { querySelector: () => null }
    const inside = (sel: string) => ({ tagName: 'BUTTON', closest: (s: string) => (s.includes(sel) ? {} : null) })
    const key = (target: object, over: object = {}) => ({ key: 'Escape', defaultPrevented: false, isComposing: false, target, ...over })
    assert.equal(shouldStopOnEscape(key(inside('role="dialog"')), noOverlay), false, 'Configurações: o diálogo some antes do ouvinte, mas a origem estava nele')
    assert.equal(shouldStopOnEscape(key(inside('role="menu"')), noOverlay), false, 'menu de contexto')
    assert.equal(shouldStopOnEscape(key(inside('role="dialog"'), { defaultPrevented: true }), noOverlay), false, 'Configurações agora também marcam a tecla como tratada')
    assert.equal(shouldStopOnEscape(key({ tagName: 'BUTTON', closest: () => null }), noOverlay), true, 'controle: botão "Rodar teste" fora de diálogo')
    assert.equal(shouldStopOnEscape(key({ tagName: 'INPUT', closest: () => null }), noOverlay), false, 'controle: busca')
  })
})

describe('REV-007: estrutura do histórico', () => {
  const good = (title: string, panes: unknown[] = [{ messages: [{ id: 'm1', from: 'user', parts: [{ k: 'text', text: 'oi' }], ts: 1 }] }, { messages: [] }]) =>
    ({ version: 1, settings: {}, connections: [], agents: [], profiles: [], conversations: [{ id: 'c1', title, updatedAt: 1, panes }] })

  test('um painel só ou mensagem sem parts: a cópia íntegra assume e o original fica guardado', () => {
    for (const bad of [good('x', [{ messages: [] }]), good('x', [{ messages: [{ id: 'm1', from: 'user', ts: 1 }] }, { messages: [] }])]) {
      const f = join(freshDir(), 'volitt.json')
      writeFileSync(f, JSON.stringify(bad))
      writeFileSync(storeFiles(f).bak, JSON.stringify(good('da cópia')))
      const r = loadStore(f, '0.1.5')
      assert.deepEqual([r.source, r.problem, r.data.conversations[0].title], ['bak', 'shape', 'da cópia'])
      assert.ok(r.corruptKept && existsSync(r.corruptKept))
      assert.deepEqual(JSON.parse(readFileSync(r.corruptKept!, 'utf8')), bad, 'o original fica intacto')
    }
  })

  test('controle: histórico antigo válido, com falas sem agent, abre do principal', () => {
    const f = join(freshDir(), 'volitt.json')
    const legacy = good('antiga', [{ messages: [{ id: 'm1', from: 'user', parts: [{ k: 'text', text: 'oi' }], ts: 1 }, { id: 'm2', from: 'agent', parts: [{ k: 'text', text: 'olá' }], ts: 2, status: 'done' }] }, { messages: [] }])
    writeFileSync(f, JSON.stringify(legacy))
    const r = loadStore(f, '0.1.5')
    assert.deepEqual([r.source, r.problem, r.data.conversations[0].title], ['main', null, 'antiga'])
  })
})

describe('Item 4: continuidade entre conversas e autoria das falas antigas', () => {
  beforeEach(() => resetApi())

  test('resumo local: par concluído do mesmo turno, não o pedido mais novo do outro lado com a resposta deste', () => {
    const c = makeConv({ panes: [
      makePane('claude', [msg('user', 'pedido A', 1), msg('agent', 'resposta A', 2, { doneAt: 5 })]),
      makePane('codex', [msg('user', 'pedido B', 4), msg('agent', 'B ainda escrevendo', 4, { status: 'streaming' })])
    ] })
    assert.equal(localSummary(c), 'Pedido: pedido A\nResposta: resposta A')
  })

  test('motor: outra conversa do projeto recebe o par concluído (pedido A + resposta A), não o pedido feito ao outro lado', async () => {
    const waiting: ((t: string) => void)[] = []
    respond('run', ((req: any, onEvent: any) => new Promise((res) => {
      const text = req.paneKey === 'c1:0' ? 'resposta A' : req.paneKey === 'c1:1' ? 'resposta B' : 'ok'
      waiting.push((t) => { onEvent({ t: 'text', delta: text }); res({ ok: true, text: t || text }) })
    })) as any)
    const s = makeState({ profiles: [makeProfile({ name: 'Proj' })], conversations: [
      makeConv({ id: 'c1', profileId: 'p1', title: 'Primeira' }), makeConv({ id: 'c2', profileId: 'p1', title: 'Segunda' })] })
    const m = mountEngine(s)
    m.engine.send('c1', 0, 'pedido A')
    await tick()
    m.engine.send('c1', 1, 'pedido B')
    await tick()
    waiting.shift()!('')   // A conclui; B segue trabalhando
    await tick(20)
    const mem = m.state().profiles[0].memory?.find((x) => x.convId === 'c1')
    assert.equal(mem?.summary, 'Pedido: pedido A\nResposta: resposta A')
    m.engine.send('c2', 0, 'continue', { share: true })
    await tick()
    const prompt = callsTo('run').at(-1)![0].prompt as string
    assert.match(prompt, /Pedido: pedido A\nResposta: resposta A/)
    assert.doesNotMatch(prompt, /Pedido: pedido B/)
  })

  test('resumo atrasado de um turno anterior não sobrescreve o mais novo', async () => {
    const finish: ((t?: string) => void)[] = []
    const summaries: ((t: string) => void)[] = []
    respond('run', ((_req: any, onEvent: any) => new Promise((res) => { finish.push(() => { onEvent({ t: 'text', delta: 'r' }); res({ ok: true, text: 'r' }) }) })) as any)
    respond('makeSummary', () => new Promise((res) => summaries.push(res as (t: string) => void)) as any)
    const m = mountEngine(makeState({ profiles: [makeProfile()], conversations: [makeConv({ profileId: 'p1' })] }))
    m.engine.send('c1', 0, 'um'); await tick(); finish.shift()!(); await tick(10)
    m.engine.send('c1', 1, 'dois'); await tick(); finish.shift()!(); await tick(10)
    assert.equal(summaries.length, 2)
    summaries[1]('resumo do turno 2'); await tick()
    summaries[0]('resumo do turno 1'); await tick()
    assert.equal(m.state().profiles[0].memory?.find((x) => x.convId === 'c1')?.summary, 'resumo do turno 2')
  })

  test('falas antigas sem autor: rótulo neutro no repasse, no contexto e na atividade; autoria gravada é preservada', () => {
    const tool = { k: 'tool' as const, id: 't1', title: 'git status', status: 'done' as const }
    const c = makeConv({ panes: [
      makePane('claude', [msg('user', 'antigo', 1), msg('agent', 'resposta antiga', 2, { parts: [tool, { k: 'text', text: 'resposta antiga' }] }), msg('agent', 'gravada', 3, { agent: 'Codex' })]),
      makePane('codex')
    ] })
    const s = makeState({ conversations: [c] })
    assert.equal(sideText(s, c, 0).all, 'Usuário: antigo\n\nAgente (autor não registrado): resposta antiga\n\nCodex: gravada')
    const ctx = shareContext(s, c, 1)
    assert.match(ctx, /\nUsuário: antigo\n\nAgente \(autor não registrado\): resposta antiga\n\nCodex: gravada$/)
    assert.doesNotMatch(ctx, /Claude CLI: resposta antiga|Usuário para Claude CLI/)
    const groups = activityFeed(c, s.agents).filter((e: any) => e.type === 'group') as any[]
    assert.deepEqual(groups.map((g) => g.name), ['Agente (autor não registrado)'])
  })
})
