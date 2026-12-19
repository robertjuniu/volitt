// Modo Equipe: concorrência entre os passos do ciclo e as mensagens do usuário, pasta do teste, coordenadora
// somente leitura, reserva de início, confirmação manual e cancelamento (src/renderer/src/engine.ts, runTeam/runTeamLoop/send).
// A matriz de aceite (parecer, teste e conferência) fica em team-acceptance.test.ts.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { makeConv, makePane, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void; stop: () => void }
let pend: Pending[] = []
beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }), stop: () => res({ ok: false, text: '', stopped: true }) })) as any)
  // Há alteração na pasta (o teste do projeto só roda quando algo mudou).
  respond('gitDiff', () => Promise.resolve({ ok: true, text: 'a.ts | 1 +\n\n', stat: 'a.ts | 1 +', paths: ['a.ts'] }))
  respond('checkRun', (req) => Promise.resolve({ status: 'passed' as const, exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600 }))
})
const running = (side: 0 | 1) => pend.filter((p) => p.req.paneKey === `c1:${side}`)
const HANDOFF = '```handoff\n{"objetivo":"x","instrucoes":["fazer x"],"criterios":["x feito"]}\n```'
const REVIEW = (d: string) => '```review\n{"decisao":"' + d + '","correcoes":[],"evidencias":["ok"]}\n```'
const team = (over: any = {}, profile: any = {}) =>
  makeState({ profiles: [makeProfile({ checkAuthId: profile.testCommand ? 'auth1' : undefined, ...profile })], conversations: [makeConv({ profileId: 'p1', target: 'team', ...over })] })

describe('Equipe: mensagens do usuário durante o ciclo', () => {
  test('durante o teste do projeto, a mensagem espera; a revisão (sessão nova) não a consome e ela vai uma vez depois; nunca dois processos no mesmo lado', async () => {
    let releaseShell!: () => void
    respond('checkRun', () => new Promise((r) => { releaseShell = () => r({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok' }) }))
    const { engine, state } = mountEngine(team({}, { testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(20)
    engine.send('c1', 0, 'use TypeScript', { share: true })     // como o App: Equipe rodando, vai para a coordenadora
    await tick()
    assert.equal(running(0).length, 0, 'não rodou na hora')
    assert.equal(state().conversations[0].panes[0].messages.at(-1)!.status, 'queued')
    releaseShell(); await tick(20)
    assert.equal(running(0).length, 1)
    // REV-005: a revisão em sessão nova recebe só o pacote dela; a mensagem continua na fila.
    assert.doesNotMatch(running(0)[0].req.prompt, /use TypeScript/)
    assert.ok(state().conversations[0].panes[0].messages.some((m) => m.status === 'queued' && m.parts.some((p) => p.k === 'text' && p.text === 'use TypeScript')))
    pend.shift()!.done(REVIEW('approved'))
    await tick(30)
    // Fim do ciclo: a fila vai pelo fluxo normal, uma vez só.
    const delivered = pend.filter((p) => /use TypeScript/.test(p.req.prompt))
    assert.equal(delivered.length, 1)
    assert.equal(delivered[0].req.paneKey, 'c1:0')
    assert.equal(state().conversations[0].panes[0].messages.filter((m) => m.status === 'queued').length, 0)
  })

  test('Equipe começa com um lado ocupado: espera ele terminar antes de coordenar', async () => {
    const { engine } = mountEngine(team())
    engine.send('c1', 0, 'pergunta solta')
    await tick()
    engine.runTeam('c1', 'objetivo da equipe')
    await tick(20)
    assert.equal(pend.length, 1, 'nada da Equipe rodou ainda')
    pend.shift()!.done('resposta')
    await tick(400)
    assert.equal(running(0).length, 1)
    assert.match(running(0)[0].req.prompt, /COORDENADORA/)
    assert.equal(running(1).length, 0)
  })

  test('Parar durante a espera cancela a Equipe sem começar', async () => {
    const { engine } = mountEngine(team())
    engine.send('c1', 0, 'pergunta solta'); await tick()
    engine.runTeam('c1', 'objetivo'); await tick()
    engine.stop('c1'); pend.shift()!.stop()
    await tick(400)
    assert.equal(pend.length, 0)
  })
})

describe('Equipe: pasta, permissões e parada', () => {
  test('o teste do projeto roda na worktree da implementadora', async () => {
    const { engine } = mountEngine(team({ panes: [makePane('claude'), makePane('codex', [], { cwd: 'C:/projeto-volitt/b', branch: 'volitt/b' })] }, { testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito'); await tick(20)
    assert.deepEqual(callsTo('checkRun').map(([r]) => [r.authId, r.cwd]), [['auth1', 'C:/projeto-volitt/b']])
  })

  test('coordenadora Antigravity (ACP, fora da matriz) não roda sozinha: a implementadora recebe o objetivo; Gemini coordena em "default"', async () => {
    const { engine, state } = mountEngine(team({ panes: [makePane('agy', [], { mode: 'volitt-bypass' }), makePane('claude')] }))
    engine.runTeam('c1', 'objetivo'); await tick()
    assert.deepEqual(pend.map((p) => p.req.paneKey), ['c1:1'], 'só a implementadora; a coordenadora ACP não planeja')
    assert.equal(pend[0].req.mode, undefined)
    assert.match(pend[0].req.prompt, /objetivo/)
    const notice = state().conversations[0].panes[0].messages.flatMap((m) => m.parts).find((x: any) => x.k === 'text' && /sem revisão automática/.test(x.text))
    assert.ok(notice, 'aviso de que a pessoa confere a entrega')
    pend = []; resetApi()
    respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }), stop: () => res({ ok: false, text: '', stopped: true }) })) as any)
    const g = mountEngine(team({ panes: [makePane('gemini', [], { mode: 'yolo' }), makePane('claude')] }))
    g.engine.runTeam('c1', 'objetivo'); await tick()
    assert.equal(pend[0].req.mode, 'default')
  })

  test('Parar durante o teste do projeto interrompe o comando', async () => {
    let finish!: (r: any) => void
    respond('checkRun', () => new Promise((r) => { finish = r }))
    const { engine, state } = mountEngine(team({}, { testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito'); await tick(20)
    const stopId = callsTo('checkRun')[0][0].stopId
    engine.stop('c1')
    assert.deepEqual(callsTo('stopShell'), [[stopId]])
    // O processo principal confirma a interrupção: a tarefa fica cancelada e nada mais é despachado.
    finish({ status: 'cancelled', durationMs: 1 }); await tick(20)
    assert.equal(pend.length, 0)
    assert.equal(state().conversations[0].tasks?.at(-1)?.state, 'cancelled')
  })
})

describe('Equipe: decisão e fim', () => {
  // Antes: '"approved" (inglês) conta como aprovação', com perfil sem comando de teste. Agora dividido em compatibilidade
  // do enum (acceptance.test.ts: parseReview mapeia 'approved' para accept) e efeito sobre a tarefa (abaixo e em
  // team-acceptance.test.ts: sem teste, entregue e aguardando conferência; com teste que passou, sucesso do check).
  test('"approved" (inglês) é um aceite legado válido: a tarefa termina sem nova chamada, aguardando conferência', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('done')
    await tick(20); pend.shift()!.done(REVIEW('approved'))
    await tick(20)
    assert.equal(pend.length, 0)
    const task = state().conversations[0].tasks!.at(-1)!
    assert.deepEqual([task.state, task.review?.decision, task.review?.written], ['delivered', 'accept', 'approved'])
    // O cartão da tarefa vai para o chat da coordenadora (e não é um cartão de conclusão antigo).
    const card = state().conversations[0].panes[0].messages.at(-1)!
    assert.deepEqual(card.parts, [{ k: 'task', taskId: task.id }])
    assert.ok(!state().conversations[0].panes.some((p) => p.messages.some((m) => m.parts.some((x) => x.k === 'summary'))))
  })

  test('cancelar pelo usuário é aviso, não erro', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); engine.stop('c1'); pend.shift()!.stop()
    await tick(20)
    assert.deepEqual(state().conversations[0].panes.map((p) => p.messages.at(-1)!.status), ['done', 'done'])
  })
})
