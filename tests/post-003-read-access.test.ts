// POST-003 (auditoria pós-implementação): planejamento e revisão autônomos só com leitura efetiva comprovada.
// O nome do modo (dontAsk, default) não é prova. Três condições com fixtures locais: (1) capacidade ausente, (2)
// configuração permissiva, (3) restrição de leitura comprovada. Em 1 e 2 nenhuma chamada de plano ou revisão começa,
// a interface explica e a pessoa confere; em 3 a revisão continua.
// Cobertura: decisão do main com fixtures (arquivos de configuração temporários e provas em memória) e motor real
// (useEngine) com IPC simulado. Valida a decisão do app, não o CLI do fornecedor: nenhuma CLI real roda.
import assert from 'node:assert/strict'
import { after, beforeEach, describe, test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { effectiveReadAccess, readCliConfig, readOnlyRefusal, type EffectiveConfig, type ReadProof } from '../src/main/read-access.ts'
import { reviewAccess } from '../src/shared/review-access.ts'
import { canConfirm, type TeamTask } from '../src/shared/acceptance.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
import type { AppState } from '../src/renderer/src/state.ts'
import type { AgentDef } from '../src/shared/types.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const claude: AgentDef = { id: 'claude', name: 'Claude CLI', kind: 'claude', command: 'claude', args: [], builtin: true }
const gemini: AgentDef = { id: 'gemini', name: 'Gemini CLI', kind: 'gemini', command: 'gemini', args: [], builtin: true }
const local = { kind: 'local' as const }
const CLEAN: EffectiveConfig = { digest: 'a'.repeat(64), permissive: [] }
const proof = (over: Partial<ReadProof> = {}): ReadProof => ({ kind: 'claude', transport: 'local', platform: 'win32', config: CLEAN.digest, method: 'fixture', at: 1, ...over })
const deps = (o: { config?: EffectiveConfig | null; proofs?: ReadProof[] } = {}) =>
  ({ platform: 'win32', config: () => (o.config === undefined ? CLEAN : o.config), proofs: () => o.proofs ?? [] })

describe('POST-003 · decisão do main (fixtures)', () => {
  test('a matriz sozinha diria "pode" para Claude local no Windows: é só condição necessária', () => {
    assert.deepEqual(reviewAccess({ kind: 'claude', connection: 'local', platform: 'win32' }), { ok: true, mode: 'dontAsk' })
  })

  test('(1) capacidade ausente: sem prova, configuração ilegível, CLI sem modo de leitura ou SSH', () => {
    assert.deepEqual(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps()), { ok: false, reason: 'read_unproven' })
    assert.deepEqual(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps({ config: null, proofs: [proof()] })), { ok: false, reason: 'read_unproven' })
    assert.equal(effectiveReadAccess({ agent: { ...claude, kind: 'acp' }, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof({ kind: 'acp' })] })).ok, false)
    assert.deepEqual(effectiveReadAccess({ agent: claude, connection: { kind: 'ssh' }, cwd: '/p' }, deps({ proofs: [proof({ transport: 'ssh' })] })), { ok: false, reason: 'transport_unverified' })
  })

  test('(2) configuração permissiva: regra allow, argumento do agente; prova antiga não vale', () => {
    const perm = { digest: CLEAN.digest, permissive: ['settings.json: allow Bash(npm:*)'] }
    assert.deepEqual(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps({ config: perm, proofs: [proof()] })), { ok: false, reason: 'config_permissive' })
    const skip = { ...claude, args: ['--dangerously-skip-permissions'] }
    assert.deepEqual(effectiveReadAccess({ agent: skip, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof()] })), { ok: false, reason: 'config_permissive' })
    assert.deepEqual(effectiveReadAccess({ agent: { ...gemini, args: ['--yolo'] }, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof({ kind: 'gemini' })] })), { ok: false, reason: 'config_permissive' })
  })

  test('(3) restrição comprovada para esta configuração: pode, no modo de leitura', () => {
    assert.deepEqual(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof()] })), { ok: true, mode: 'dontAsk' })
    // A prova é presa à configuração e ao sistema: mudou a configuração ou o sistema, deixa de valer.
    assert.equal(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof({ config: 'b'.repeat(64) })] })).ok, false)
    assert.equal(effectiveReadAccess({ agent: claude, connection: local, cwd: 'C:/p' }, deps({ proofs: [proof({ platform: 'linux' })] })).ok, false)
  })

  test('agent:run recusa plano e revisão sem leitura comprovada ou fora do modo dela; a escritora não passa por aqui', () => {
    const no = { ok: false as const, reason: 'read_unproven' as const }, yes = { ok: true as const, mode: 'dontAsk' }
    assert.equal(readOnlyRefusal({ task: { role: 'plan' }, mode: 'dontAsk' }, no), 'read_unproven')
    assert.equal(readOnlyRefusal({ task: { role: 'review' }, mode: 'dontAsk' }, no), 'read_unproven')
    assert.equal(readOnlyRefusal({ task: { role: 'review' }, mode: 'default' }, yes), 'mode_mismatch')
    assert.equal(readOnlyRefusal({ task: { role: 'review' }, mode: 'dontAsk' }, yes), null)
    assert.equal(readOnlyRefusal({ task: { role: 'writer' } }, no), null)
    assert.equal(readOnlyRefusal({}, no), null)
  })
})

describe('POST-003 · configuração lida dos arquivos (fixture local)', () => {
  const root = mkdtempSync(join(tmpdir(), 'volitt-post003-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home'), proj = join(root, 'proj')
  const env = { USERPROFILE: home, ProgramFiles: join(root, 'pf') }
  const put = (f: string, text: string) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text) }

  test('sem arquivos: configuração conhecida, sem liberação; o digest muda quando um arquivo muda', () => {
    const a = readCliConfig(claude, proj, env)!
    assert.deepEqual(a.permissive, [])
    put(join(proj, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Read', 'Grep'] } }))
    const b = readCliConfig(claude, proj, env)!
    assert.deepEqual(b.permissive, [])
    assert.notEqual(a.digest, b.digest)
  })

  test('regra allow de escrita ou comando, ou gancho: permissiva', () => {
    put(join(proj, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test:*)', 'Edit'] } }))
    put(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: '*', hooks: [] }] } }))
    const c = readCliConfig(claude, proj, env)!
    assert.equal(c.permissive.length, 3)
    assert.match(c.permissive.join('\n'), /allow Bash\(npm test:\*\)/)
    put(join(home, '.gemini', 'settings.json'), JSON.stringify({ tools: { autoAccept: true } }))
    assert.match(readCliConfig(gemini, proj, env)!.permissive.join('\n'), /autoAccept/)
  })

  test('JSON ilegível: configuração desconhecida (null), que conta como não comprovada', () => {
    put(join(proj, '.gemini', 'settings.json'), '{ quebrado')
    assert.equal(readCliConfig(gemini, proj, env), null)
  })
})

// ---------- No motor: o que a pessoa vê e quais chamadas começam ----------

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 }
const CAND = { v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff', diffTruncated: false }

beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(CAND) as any)
  respond('checkRun', ((req: any) => Promise.resolve({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })) as any)
})
const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa"]}\n```'
const V1 = '```review\n' + JSON.stringify({ v: 1, decision: 'accept', criteria: ['c1', 'check'], findings: [] }) + '\n```'
const team = (o: { solo?: boolean } = {}) => makeState({
  profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 1 })],
  conversations: [makeConv({ profileId: 'p1', target: 'team', ...(o.solo ? { autoReview: false } : {}) })]
})
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)! as TeamTask
const roles = () => callsTo('run').map((c) => c[0].task?.role)
const texts = (s: AppState) => s.conversations[0].panes.flatMap((p) => p.messages.flatMap((m) => m.parts.map((x: any) => x.text ?? ''))).join('\n')

describe('POST-003 · no motor', () => {
  for (const [label, reason, why] of [
    ['(1) capacidade ausente', 'read_unproven', /não foi comprovada neste computador/],
    ['(2) configuração permissiva', 'config_permissive', /libera escrita ou comandos/]
  ] as const) {
    test(`${label}: nenhuma chamada de plano ou revisão; a interface explica; a pessoa confere`, async () => {
      respond('readAccess', () => Promise.resolve({ ok: false, reason }) as any)
      const m = mountEngine(team())
      m.engine.runTeam('c1', 'somar')
      await tick(20)
      assert.deepEqual(roles(), ['writer'], 'só a implementadora é chamada')
      pend.shift()!.done('feito')
      await tick(30)
      assert.deepEqual(roles(), ['writer'], 'nenhuma revisão autônoma depois da entrega')
      const tk = taskOf(m.state())
      assert.deepEqual([tk.noReviewer, tk.state, tk.reason], [reason, 'pending', 'reviewer_unrestricted'])
      assert.match(texts(m.state()), why, 'a conversa diz por que não há revisão automática')
      const v = taskView(tk, { hasCheck: true, canAutoCheck: true, reviewer: { ok: false, reason } })
      assert.match(v.facts.find((f) => f.label === 'Revisão')!.value, why)
      assert.deepEqual([v.canConfirm, canConfirm(tk), v.opinion], [true, true, false], 'conferência humana oferecida; sem segunda opinião')
    })
  }

  test('segunda opinião pedida sem leitura comprovada: recusada antes de chamar', async () => {
    const m = mountEngine(team({ solo: true }))
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    respond('readAccess', () => Promise.resolve({ ok: false, reason: 'read_unproven' }) as any)
    const runs = callsTo('run').length
    assert.equal(await m.engine.askOpinion('c1', taskOf(m.state()).id), 'refused')
    assert.equal(callsTo('run').length, runs, 'nenhuma chamada nova')
  })

  test('resposta inválida ou ausente do main (preload antigo): não comprovada', async () => {
    respond('readAccess', () => Promise.resolve(undefined) as any)
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(20)
    assert.deepEqual(roles(), ['writer'])
    assert.equal(taskOf(m.state()).noReviewer, 'read_unproven')
  })

  test('(3) leitura comprovada: plano e revisão seguem, no modo de leitura', async () => {
    respond('readAccess', () => Promise.resolve({ ok: true, mode: 'dontAsk' }) as any)
    const m = mountEngine(team())
    m.engine.runTeam('c1', 'somar')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(V1)
    await tick(30)
    assert.deepEqual(roles(), ['plan', 'writer', 'review'])
    assert.deepEqual(callsTo('run').filter((c) => c[0].task.role !== 'writer').map((c) => c[0].mode), ['dontAsk', 'dontAsk'])
    assert.equal(callsTo('readAccess')[0][2], 'C:/projeto', 'o main decide pela pasta da coordenadora')
    assert.deepEqual([taskOf(m.state()).noReviewer, taskOf(m.state()).state], [undefined, 'test_passed'])
  })
})
