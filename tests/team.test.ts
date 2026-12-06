// Modo Equipe: concorrência entre os passos do ciclo e as mensagens do usuário, pasta do teste, coordenadora
// somente leitura, decisão da revisão e cancelamento (src/renderer/src/engine.ts, runTeam/runTeamLoop/send).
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
  respond('shell', () => Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 }) as any)
})
const running = (side: 0 | 1) => pend.filter((p) => p.req.paneKey === `c1:${side}`)
const HANDOFF = '```handoff\n{"objetivo":"x","instrucoes":["fazer x"],"criterios":["x feito"]}\n```'
const REVIEW = (d: string) => '```review\n{"decisao":"' + d + '","correcoes":[],"evidencias":["ok"]}\n```'
const team = (over: any = {}, profile: any = {}) =>
  makeState({ profiles: [makeProfile(profile)], conversations: [makeConv({ profileId: 'p1', target: 'team', ...over })] })

describe('Equipe: mensagens do usuário durante o ciclo', () => {
  test('durante o teste do projeto, a mensagem espera e vai junto da revisão; nunca dois processos no mesmo lado', async () => {
    let releaseShell!: () => void
    respond('shell', ((_c: any, _cwd: string, cmd: string) => cmd === 'npm test'
      ? new Promise((r) => { releaseShell = () => r({ code: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 }) })
      : Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false, durationMs: 1 })) as any)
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
    assert.match(running(0)[0].req.prompt, /enquanto você trabalhava:\n- use TypeScript/)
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
    assert.equal(callsTo('shell').find((a) => a[2] === 'npm test')![1], 'C:/projeto-volitt/b')
  })

  test('coordenadora Antigravity em "Sem restrições" roda sem esse modo; Gemini, em "default"', async () => {
    const { engine } = mountEngine(team({ panes: [makePane('agy', [], { mode: 'volitt-bypass' }), makePane('claude')] }))
    engine.runTeam('c1', 'objetivo'); await tick()
    assert.equal(pend[0].req.mode, undefined)
    pend = []; resetApi()
    respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }), stop: () => res({ ok: false, text: '', stopped: true }) })) as any)
    const g = mountEngine(team({ panes: [makePane('gemini', [], { mode: 'yolo' }), makePane('claude')] }))
    g.engine.runTeam('c1', 'objetivo'); await tick()
    assert.equal(pend[0].req.mode, 'default')
  })

  test('Parar durante o teste do projeto interrompe o comando', async () => {
    respond('shell', (() => new Promise(() => {})) as any)
    const { engine } = mountEngine(team({}, { testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito'); await tick(20)
    const stopId = callsTo('shell').find((a) => a[2] === 'npm test')![5]
    engine.stop('c1')
    assert.deepEqual(callsTo('stopShell'), [[stopId]])
  })
})

describe('Equipe: decisão e fim', () => {
  test('"approved" (inglês) conta como aprovação', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('done')
    await tick(20); pend.shift()!.done(REVIEW('approved'))
    await tick(20)
    assert.equal(pend.length, 0)
    assert.ok(state().conversations[0].panes[0].messages.some((m) => m.parts.some((p) => p.k === 'summary')))
  })

  test('cancelar pelo usuário é aviso, não erro', async () => {
    const { engine, state } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    await tick(); engine.stop('c1'); pend.shift()!.stop()
    await tick(20)
    assert.deepEqual(state().conversations[0].panes.map((p) => p.messages.at(-1)!.status), ['done', 'done'])
  })
})
