// Piloto da E6 (T24–T26), partes puras: sorteio e cegamento, manifesto estrito e sem texto cru, regras de desfecho,
// pares, portão e decisão pré-registrados, hash do pré-registro e a trava que impede chamada real sem cota.
// Cobertura: funções puras do instrumento; o ensaio com processos fica em pilot-rehearsal.test.ts.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { assertSimulatedOnly } from '../eval/pilot/lib/executor.ts'
import { parseTrajectory, type TrajectoryManifest } from '../eval/pilot/lib/manifest.ts'
import type { OracleResult } from '../eval/pilot/lib/oracle.ts'
import { preregHash } from '../eval/pilot/lib/paths.ts'
import { ARMS, MAX_CALLS, makePlan, ORDERS, type Arm } from '../eval/pilot/lib/schedule.ts'
import { analyze, correct, mcnemarExact, outcomeOf, type GateRules, type Outcome } from '../eval/pilot/lib/score.ts'
import { inScope, specProblems } from '../eval/pilot/lib/spec.ts'
import type { AgentDef } from '../src/shared/types.ts'

const H = (c: string) => c.repeat(64)
const TASKS = ['L1', 'L2', 'L3', 'L4', 'X1', 'X2', 'X3', 'X4', 'R1', 'R2', 'R3', 'R4'].map((id) => ({ id, class: id[0] === 'L' ? 'local' : id[0] === 'X' ? 'cross' : 'review' }))

function mf(o: Partial<TrajectoryManifest> = {}): TrajectoryManifest {
  return {
    format: 'volitt.pilot-trajectory', v: 1, prereg: H('a'), runId: 'Rteste', simulated: true, blind: 'J000001',
    task: { id: 'L1', hash: H('b') }, block: 1, seq: 1, attempt: 1, env: H('c'),
    limits: { maxCalls: 3, ceilingMs: 1000, nominalMs: 1_200_000, checkTimeoutSec: 60 }, startedAt: 1,
    calls: [], checks: [], candidates: { pre: null, final: { digest: H('d'), changed: 1, patchHash: H('e'), patchBytes: 10 } },
    flow: { state: 'test_passed', reason: null }, end: { reason: 'completed', elapsedMs: 100, cause: null },
    invariants: { oracleLeak: false, rolesMatch: true, reviewReadOnly: null, reviewFreshSession: null, writerSessionKept: null, callsWithinLimit: true, helpers: 0 },
    ...o
  }
}
const oracle = (o: Partial<OracleResult> = {}): OracleResult => ({
  format: 'volitt.pilot-oracle', v: 1, blind: 'J000001', stage: 'final', task: 'L1', digest: H('d'),
  goal: 'pass', guard: 'pass', changed: 1, outside: 0, forbidden: 0, outputHash: H('f'), ...o
})
const call = (n: number, role: 'writer' | 'review' | 'self_review' | 'correction') => ({
  n, role, session: role === 'writer' || role === 'review' ? 'new' as const : 'resume' as const, readOnly: role.includes('review'), agentKind: 'codex',
  model: { requested: 'sim-escritora', observed: null }, promptHash: H('1'), promptBytes: 10, outputBytes: 10, durationMs: 5,
  status: 'ok' as const, cause: null, usage: null, review: null, seen: { role, leak: false, promptMatches: true }
})

describe('sorteio e cegamento', () => {
  test('mesma semente, mesmo plano; outra semente, outro plano', () => {
    assert.deepEqual(makePlan(TASKS, 7), makePlan(TASKS, 7))
    assert.notDeepEqual(makePlan(TASKS, 7).slots.map((s) => s.blind), makePlan(TASKS, 8).slots.map((s) => s.blind))
  })

  test('cada tarefa nos três braços, seis ordens duas vezes, códigos únicos e sem o braço', () => {
    const p = makePlan(TASKS, 20261208, 3)
    assert.equal(p.slots.length, 36)
    assert.deepEqual(p.slots.map((s) => s.seq), Array.from({ length: 36 }, (_, i) => i + 1))
    for (const t of TASKS) assert.deepEqual(p.slots.filter((s) => s.task === t.id).map((s) => s.arm).sort(), ['A', 'B', 'C'])
    const orders = p.blocks.flatMap((b) => b.tasks.map((t) => t.order.join('')))
    for (const o of ORDERS) assert.equal(orders.filter((x) => x === o.join('')).length, 2, `ordem ${o.join('')}`)
    const blinds = p.slots.map((s) => s.blind)
    assert.equal(new Set(blinds).size, 36)
    for (const b of blinds) {
      assert.match(b, /^J[0-9a-f]{6}$/)
      assert.ok(!/[ABC]/.test(b.slice(1)), 'o código cego não carrega letra de braço')
    }
  })

  test('blocos com quatro tarefas e as três classes em cada um', () => {
    const p = makePlan(TASKS, 20261208, 3)
    assert.equal(p.blocks.length, 3)
    for (const b of p.blocks) {
      assert.equal(b.tasks.length, 4)
      assert.deepEqual(new Set(b.tasks.map((t) => t.task[0])), new Set(['L', 'X', 'R']))
    }
    assert.equal(new Set(p.blocks.flatMap((b) => b.tasks.map((t) => t.task))).size, 12)
  })

  test('teto de chamadas por braço igual ao pré-registro', () => {
    assert.deepEqual(MAX_CALLS, { A: 1, B: 3, C: 3 })
  })
})

describe('manifesto estrito e sem texto cru', () => {
  test('um manifesto completo passa', () => {
    const r = parseTrajectory(JSON.stringify(mf({ calls: [call(1, 'writer')] })))
    assert.equal(r.ok, true)
  })

  test('campo a mais, texto cru na causa, modelo com espaço, coleta não simulada e JSON quebrado são recusados', () => {
    const bad: [string, string][] = [
      [JSON.stringify({ ...mf(), resposta: 'Implementei o pedido.' }), 'campos a mais ou faltando'],
      [JSON.stringify(mf({ calls: [{ ...call(1, 'writer'), status: 'error', cause: "You've hit your usage limit" }] })), 'chamadas'],
      [JSON.stringify(mf({ calls: [{ ...call(1, 'writer'), model: { requested: 'modelo com espaço', observed: null } }] })), 'chamadas'],
      [JSON.stringify(mf({ calls: [{ ...call(1, 'writer'), prompt: 'Tarefa: ...' } as any] })), 'chamadas'],
      [JSON.stringify(mf({ calls: [call(2, 'writer')] })), 'numeração das chamadas'],
      [JSON.stringify(mf({ simulated: false as any })), 'identificação'],
      [JSON.stringify(mf({ blind: 'A-0001' })), 'identificação'],
      [JSON.stringify(mf({ invariants: { ...mf().invariants, helpers: 1 as any } })), 'invariantes'],
      ['{', 'JSON inválido']
    ]
    for (const [text, problem] of bad) {
      const r = parseTrajectory(text)
      assert.equal(r.ok, false, text.slice(0, 80))
      if (!r.ok) assert.equal(r.problem, problem)
    }
  })
})

describe('desfecho por trajetória', () => {
  test('mudança: meta, guarda e escopo; sem mudança: nada alterado; esclarecimento: avaliação humana', () => {
    assert.equal(correct('change', oracle(), null), true)
    assert.equal(correct('change', oracle({ goal: 'fail' }), null), false)
    assert.equal(correct('change', oracle({ outside: 1 }), null), false)
    assert.equal(correct('change', oracle({ forbidden: 1 }), null), false)
    assert.equal(correct('no_change', oracle({ changed: 0 }), null), true)
    assert.equal(correct('no_change', oracle({ changed: 1 }), null), false)
    assert.equal(correct('clarify', oracle({ changed: 0, goal: 'n/a' }), true), true)
    assert.equal(correct('clarify', oracle({ changed: 0, goal: 'n/a' }), false), false)
    assert.equal(correct('clarify', oracle({ changed: 0, goal: 'n/a' }), null), null, 'sem avaliação humana, sem desfecho')
    assert.equal(correct('clarify', oracle({ changed: 2, goal: 'n/a' }), true), false, 'alterou sem perguntar')
  })

  test('aprovação falsa, deterioração, defeito crítico e estouro do teto', () => {
    const base = { arm: 'C' as Arm, class: 'local' as const, expect: 'change' as const, asked: null, maxCalls: 3 }
    // POST-005: test_passed não é aceite (v2); a leitura v1 continua guardada. A aprovação falsa v2 vem de verified.
    const tp = outcomeOf(mf(), { ...base, final: oracle({ goal: 'fail' }), pre: null })
    assert.deepEqual([tp.approved, tp.falseApproval, tp.v1.falseApproval], [false, false, true])
    const fa = outcomeOf(mf({ flow: { state: 'verified', reason: null } }), { ...base, final: oracle({ goal: 'fail' }), pre: null })
    assert.equal(fa.approved, true); assert.equal(fa.success, false); assert.equal(fa.falseApproval, true)
    const pre = { digest: H('9'), changed: 1, patchHash: null, patchBytes: 0 }
    const det = outcomeOf(mf({ candidates: { pre, final: mf().candidates.final } }), { ...base, pre: oracle({ stage: 'pre', digest: H('9') }), final: oracle({ goal: 'fail' }) })
    assert.equal(det.preSuccess, true); assert.equal(det.deteriorated, true)
    const crit = outcomeOf(mf({ flow: { state: 'pending', reason: 'check_failed' } }), { ...base, final: oracle({ guard: 'fail' }), pre: null })
    assert.equal(crit.critical, true); assert.equal(crit.approved, false)
    const ceil = outcomeOf(mf({ end: { reason: 'ceiling', elapsedMs: 1000, cause: 'deadline' }, flow: { state: 'pending', reason: 'budget_time' } }), { ...base, final: oracle(), pre: null })
    assert.equal(ceil.success, false, 'estouro do teto é falha mesmo com candidato correto (intenção de tratar)')
    const ext = outcomeOf(mf({ end: { reason: 'external', elapsedMs: 10, cause: 'quota' } }), { ...base, final: oracle(), pre: null })
    assert.equal(ext.external, true)
  })

  test('problemas do aparato: vazamento, papel trocado, chamadas além do teto, outro candidato, falha do executor', () => {
    const base = { arm: 'A' as Arm, class: 'local' as const, expect: 'change' as const, asked: null, maxCalls: 1, pre: null }
    const o = outcomeOf(mf({
      calls: [call(1, 'writer'), call(2, 'correction')],
      invariants: { ...mf().invariants, oracleLeak: true, rolesMatch: false },
      end: { reason: 'executor_error', elapsedMs: 1, cause: 'executor' }
    }), { ...base, final: oracle({ digest: H('7') }) })
    assert.equal(o.instrument.length, 5)
  })

  test('falta de avaliação vira faltante, não sucesso nem falha', () => {
    const o = outcomeOf(mf(), { arm: 'A', class: 'review', expect: 'clarify', asked: null, maxCalls: 1, final: oracle({ changed: 0, goal: 'n/a' }), pre: null })
    assert.equal(o.success, null)
    assert.deepEqual(o.missing, ['avaliação humana do esclarecimento'])
    const none = outcomeOf(mf(), { arm: 'A', class: 'local', expect: 'change', asked: null, maxCalls: 1, final: null, pre: null })
    assert.equal(none.success, null)
    assert.deepEqual(none.missing, ['avaliação oculta do candidato final'])
  })
})

// ---------- Pares, portão e decisão ----------

const RULES: GateRules = { minValidTriplets: 10, benefitTasksVsB: 2 }
const IDS = TASKS.map((t) => t.id)
const expectOf = (id: string) => (id === 'R1' || id === 'R2' ? 'clarify' : id === 'R3' ? 'no_change' : 'change') as 'change' | 'no_change' | 'clarify'
const planned = IDS.flatMap((task) => ARMS.map((arm) => ({ blind: `J${task}${arm}`, task, arm, class: TASKS.find((t) => t.id === task)!.class as any, expect: expectOf(task) })))
function oc(task: string, arm: Arm, success: boolean, o: Partial<Outcome> = {}): Outcome {
  return {
    blind: `J${task}${arm}`, seq: 1, block: 1, task, class: 'local', expect: expectOf(task), arm, end: 'completed', calls: arm === 'A' ? 1 : 2,
    elapsedMs: 100, flowState: success ? 'verified' : 'pending', flowReason: null, publicPass: success, publicFalsePass: false, accept: success ? 'automatic' : 'none',
    approved: success, publicCheckFailed: false, v1: { approved: success, falseApproval: false },
    success, preSuccess: arm === 'A' ? null : false, falseApproval: false, deteriorated: false, critical: false, external: false,
    instrument: [], missing: [], ...o
  }
}
/** Todos acertam as tarefas listadas em `wins` de cada braço. */
function outcomes(wins: Record<Arm, string[]>, tweak: (o: Outcome) => Outcome = (o) => o): Outcome[] {
  return IDS.flatMap((task) => ARMS.map((arm) => tweak(oc(task, arm, wins[arm].includes(task)))))
}

describe('pares, portão e decisão pré-registrada', () => {
  test('C resolve duas tarefas a mais que B, sem mais defeito crítico: prosseguir', () => {
    const a = analyze(planned, outcomes({ A: ['L1'], B: ['L1', 'L2'], C: ['L1', 'L2', 'X1', 'X2'] }), RULES)
    assert.equal(a.gate.pass, true)
    assert.equal(a.gate.validTriplets, 12)
    assert.equal(a.decision.kind, 'prosseguir')
    const bc = a.pairs.find((p) => p.first === 'B' && p.second === 'C')!
    assert.deepEqual(bc.onlySecond, ['X1', 'X2'])
    assert.deepEqual(bc.onlyFirst, [])
    assert.equal(bc.both + bc.onlyFirst.length + bc.onlySecond.length + bc.neither, 10, 'esclarecimentos ficam fora dos pares')
    assert.equal(bc.exactP, 0.5)
    assert.equal(a.main.C.success, 4)
    assert.equal(a.main.C.n, 10)
  })

  test('benefício em uma tarefa só: reformular', () => {
    const a = analyze(planned, outcomes({ A: [], B: ['L1'], C: ['L1', 'L2'] }), RULES)
    assert.equal(a.decision.kind, 'reformular')
  })

  test('C com mais chamadas, nada a mais resolvido e deterioração: parar', () => {
    const a = analyze(planned, outcomes({ A: [], B: ['L1', 'L2'], C: ['L1'] }, (o) =>
      o.arm === 'C' ? { ...o, calls: 3, deteriorated: o.task === 'L2', preSuccess: o.task === 'L2' } : o), RULES)
    assert.equal(a.decision.kind, 'parar')
  })

  test('manifesto faltando: registro incompleto, pausar; o faltante aparece pelo código', () => {
    const xs = outcomes({ A: [], B: [], C: IDS }).filter((o) => o.blind !== 'JL1C')
    const a = analyze(planned, xs, RULES)
    assert.deepEqual(a.missingManifests, ['JL1C'])
    assert.equal(a.gate.registryComplete, false)
    assert.equal(a.decision.kind, 'pausar')
    assert.equal(a.triplets.find((t) => t.task === 'L1')!.valid, false)
  })

  test('aprovação com teste público falho: portão fecha', () => {
    const a = analyze(planned, outcomes({ A: [], B: [], C: IDS }, (o) => (o.blind === 'JX1A' ? { ...o, approved: true, publicCheckFailed: true } : o)), RULES)
    assert.deepEqual(a.gate.approvalsOnFailedCheck, ['JX1A'])
    assert.equal(a.gate.pass, false)
    assert.equal(a.decision.kind, 'pausar')
  })

  test('três falhas externas: nove trincas válidas, abaixo do mínimo', () => {
    const a = analyze(planned, outcomes({ A: [], B: [], C: IDS }, (o) => (['L1', 'L2', 'L3'].includes(o.task) && o.arm === 'B' ? { ...o, end: 'external', external: true } : o)), RULES)
    assert.equal(a.gate.validTriplets, 9)
    assert.equal(a.decision.kind, 'pausar')
  })

  test('problema do aparato pausa a coleta mesmo com placar favorável', () => {
    const a = analyze(planned, outcomes({ A: [], B: [], C: IDS }), RULES, ['bloco 2: o ambiente mudou durante o bloco'])
    assert.equal(a.decision.kind, 'pausar')
    assert.equal(a.gate.pass, false)
  })

  test('sem sucesso, custo por resolvida fica indefinido; mediana e amplitude do tempo', () => {
    const a = analyze(planned, outcomes({ A: [], B: [], C: [] }, (o) => ({ ...o, elapsedMs: o.task === 'L1' ? 900 : 100 })), RULES)
    assert.equal(a.main.A.success, 0)
    assert.equal(a.main.A.callsPerSuccess, null)
    assert.equal(a.main.A.msPerSuccess, null)
    assert.equal(a.main.A.medianMs, 100)
    assert.equal(a.main.A.maxMs, 900)
    assert.equal(a.clarify.A.n, 2)
  })

  test('McNemar exato e o menor p possível', () => {
    assert.equal(mcnemarExact(0, 0), null)
    assert.equal(mcnemarExact(0, 3), 0.25)
    assert.equal(mcnemarExact(2, 3), 1)
    assert.ok(Math.abs(mcnemarExact(0, 6)! - 0.03125) < 1e-12)
  })
})

describe('pré-registro, ficha e trava do simulado', () => {
  test('hash canônico: fim de linha e espaços não mudam; um valor muda', () => {
    const a = '{\n  "seed": 1,\n  "x": [1, 2]\n}\n'
    assert.equal(preregHash(a), preregHash(a.replace(/\n/g, '\r\n')))
    assert.equal(preregHash(a), preregHash('{"seed":1,"x":[1,2]}'))
    assert.notEqual(preregHash(a), preregHash('{"seed":2,"x":[1,2]}'))
  })

  test('escopo da rubrica', () => {
    const scope = { allow: ['src/'], forbid: ['test/', 'package.json'] }
    assert.equal(inScope('src/a.mjs', scope), 'ok')
    assert.equal(inScope('test/public.test.mjs', scope), 'forbidden')
    assert.equal(inScope('package.json', scope), 'forbidden')
    assert.equal(inScope('README.md', scope), 'outside')
  })

  test('ficha com campo extra ou esclarecimento com meta é recusada', () => {
    assert.ok(specProblems({ v: 1, id: 'L1' }).length > 0)
    assert.ok(specProblems(null).length > 0)
  })

  test('chamada real sem cota é recusada; só o CLI simulado passa', () => {
    const fake = 'C:/x/fake-cli.mjs'
    const sim: AgentDef = { id: 's', name: 's', kind: 'codex', command: process.execPath, args: [fake] }
    assert.doesNotThrow(() => assertSimulatedOnly(sim, fake, 0))
    const real: AgentDef = { id: 'r', name: 'r', kind: 'codex', command: 'codex', args: [] }
    assert.throws(() => assertSimulatedOnly(real, fake, 0), /cota destinada/)
    assert.throws(() => assertSimulatedOnly(real, fake, 84), /só roda o ensaio simulado/)
    assert.throws(() => assertSimulatedOnly({ ...sim, args: [fake, '--outro'] }, fake, 0), /cota destinada/)
  })
})
