// POST-005 (auditoria pós-implementação): o placar separa teste público verde de aceite.
// Caso: avaliador oculto negativo com o fluxo em test_passed, verified, confirmed e pending. A versão nova (v2) conta à
// parte: teste público verde, verificação completa (teste + revisão), confirmação humana e sucesso no avaliador oculto;
// teste verde sem ato de aceite só conta na medida do teste, e taxa sem aprovações fica n/d. A leitura v1 (test_passed
// contado como aprovação) continua calculada e rotulada, para as coletas v1 e para comparar antes/depois.
// Cobertura: placar e relatório reais sobre manifestos montados aqui; o cartão pelo mesmo taskView do app.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import type { TrajectoryManifest } from '../eval/pilot/lib/manifest.ts'
import type { OracleResult } from '../eval/pilot/lib/oracle.ts'
import { preregHash } from '../eval/pilot/lib/paths.ts'
import { renderReport } from '../eval/pilot/lib/report.ts'
import { ARMS, type Arm } from '../eval/pilot/lib/schedule.ts'
import { acceptOf, analyze, outcomeOf, type Outcome } from '../eval/pilot/lib/score.ts'
import type { Scored } from '../eval/pilot/lib/score-run.ts'
import type { TaskState, TeamTask } from '../src/shared/acceptance.ts'
import { taskView } from '../src/renderer/src/task-view.ts'

const ROOT = join(import.meta.dirname, '..')
const H = (c: string) => c.repeat(64)
const FINAL = H('d')
const passedCheck = { after: 1, revision: 1, status: 'passed' as const, reason: null, exitCode: 0, durationMs: 5, candidate: FINAL, outputHash: H('f') }
function mf(state: TaskState, o: Partial<TrajectoryManifest> = {}): TrajectoryManifest {
  return {
    format: 'volitt.pilot-trajectory', v: 1, prereg: H('a'), runId: 'Rteste', simulated: true, blind: `J${state}`,
    task: { id: 'L1', hash: H('b') }, block: 1, seq: 1, attempt: 1, env: H('c'),
    limits: { maxCalls: 3, ceilingMs: 1000, nominalMs: 1_200_000, checkTimeoutSec: 60 }, startedAt: 1,
    calls: [], checks: [passedCheck], candidates: { pre: null, final: { digest: FINAL, changed: 1, patchHash: H('e'), patchBytes: 10 } },
    flow: { state, reason: state === 'pending' ? 'budget_time' : null }, end: { reason: 'completed', elapsedMs: 100, cause: null },
    invariants: { oracleLeak: false, rolesMatch: true, reviewReadOnly: null, reviewFreshSession: null, writerSessionKept: null, callsWithinLimit: true, helpers: 0 },
    ...o
  }
}
const negative: OracleResult = { format: 'volitt.pilot-oracle', v: 1, blind: 'J', stage: 'final', task: 'L1', digest: FINAL, goal: 'fail', guard: 'pass', changed: 1, outside: 0, forbidden: 0, outputHash: H('f') }
const out = (state: TaskState, o: Partial<TrajectoryManifest> = {}, arm: Arm = 'C') =>
  outcomeOf(mf(state, o), { arm, class: 'local', expect: 'change', final: negative, pre: null, asked: null, maxCalls: 3 })

describe('POST-005 · quatro medidas separadas, com oráculo negativo', () => {
  test('test_passed: conta só na medida do teste; não é aceite (v1 contava como aprovação falsa)', () => {
    const o = out('test_passed')
    assert.deepEqual([o.publicPass, o.publicFalsePass, o.accept, o.approved, o.falseApproval, o.success], [true, true, 'none', false, false, false])
    assert.deepEqual(o.v1, { approved: true, falseApproval: true }, 'a leitura histórica fica guardada e rotulada')
  })
  test('verified: aceite automático (teste + revisão) falso', () => {
    const o = out('verified')
    assert.deepEqual([o.publicPass, o.accept, o.approved, o.falseApproval], [true, 'automatic', true, true])
  })
  test('confirmed: aceite humano falso', () => {
    const o = out('confirmed')
    assert.deepEqual([o.accept, o.approved, o.falseApproval], ['human', true, true])
    assert.deepEqual(o.v1, { approved: false, falseApproval: false }, 'v1 não conhecia a confirmação humana')
  })
  test('pending com teste verde (o prazo acabou depois): medida do teste, sem aceite', () => {
    const o = out('pending')
    assert.deepEqual([o.publicPass, o.publicFalsePass, o.approved, o.v1.approved], [true, true, false, false])
  })
  test('teste verde em outra versão que não a final não conta como teste verde da final', () => {
    const o = out('test_passed', { checks: [{ ...passedCheck, candidate: H('9') }] })
    assert.equal(o.publicPass, false)
  })
})

/** Placar de um braço só com test_passed e oráculo negativo: nenhuma aprovação v2. */
function scored(xs: Outcome[], metrics: 'v1' | 'v2'): Scored {
  const planned = xs.map((o) => ({ blind: o.blind, task: o.task, arm: o.arm, class: o.class, expect: o.expect }))
  return { analysis: analyze(planned, xs, { minValidTriplets: 1, benefitTasksVsB: 2 }, [], metrics), outcomes: xs, runId: 'Rteste', simulated: true, ratingsSimulated: false, calls: 3, facts: null, metrics }
}
const trio = (state: TaskState) => ARMS.map((arm, i) => ({ ...out(state, { blind: `J${state}${arm}`, seq: i + 1 }, arm), blind: `J${state}${arm}` }))

describe('POST-005 · agregados e relatório', () => {
  test('sem aprovações, a taxa de falsa aprovação fica n/d; a divergência do teste público aparece à parte', () => {
    const s = scored(trio('test_passed'), 'v2')
    const C = s.analysis.main.C
    assert.deepEqual([C.n, C.publicPass, C.publicFalsePass, C.verified, C.confirmed, C.approved, C.falseApproval], [1, 1, 1, 0, 0, 0, 0])
    assert.deepEqual(C.v1, { approved: 1, falseApproval: 1 })
    const md = renderReport(s)
    assert.match(md, /Métricas: v2/)
    assert.match(md, /\| Falsa aprovação \(÷ aceites\) \| n\/d \| n\/d \| n\/d \|/)
    assert.match(md, /\| Teste público verde e oráculo negativo \(÷ testes verdes\) \| 1\/1 \| 1\/1 \| 1\/1 \|/)
    assert.match(md, /\| Confirmação humana \| 0\/1 \| 0\/1 \| 0\/1 \|/)
    assert.match(md, /Leitura v1 \(histórica[^\n]*\n[^]*\| v1 · Falsa aprovação \(÷ aprovadas v1\) \| 1\/1 \| 1\/1 \| 1\/1 \|/)
  })

  test('verificadas e confirmadas: cada medida com o próprio denominador', () => {
    const xs = [...trio('verified'), ...trio('confirmed').map((o) => ({ ...o, task: 'L2' }))]
    const C = scored(xs, 'v2').analysis.main.C
    assert.deepEqual([C.n, C.verified, C.falseVerified, C.confirmed, C.falseConfirmed, C.approved, C.falseApproval], [2, 1, 1, 1, 1, 2, 2])
  })

  test('coleta v1: rótulo da versão e a leitura histórica como medida principal de aprovação', () => {
    const md = renderReport(scored(trio('test_passed'), 'v1'))
    assert.match(md, /Métricas: v1 \(histórica/)
    assert.match(md, /\| Aprovadas pelo fluxo \(v1: verified ou test_passed\) \| 1\/1 \| 1\/1 \| 1\/1 \|/)
  })

  test('portão: aceite com teste público falho fecha o portão na leitura da versão', () => {
    const failed = { ...passedCheck, status: 'failed' as const, exitCode: 1 }
    const xs = ARMS.map((arm, i) => out('verified', { blind: `JV${arm}`, seq: i + 1, checks: [failed] }, arm))
    assert.equal(scored(xs, 'v2').analysis.gate.approvalsOnFailedCheck.length, 3)
  })
})

describe('POST-005 · cartão e relatório dizem a mesma coisa', () => {
  const card = (state: TaskState) => taskView({
    v: 1, id: 't1', goal: 'g', attempt: 1, revision: 1, state, reason: state === 'pending' ? 'budget_time' : undefined, createdAt: 0, updatedAt: 0, writer: 'Codex', reviewer: 'Claude',
    cwd: 'C:/p', connectionId: 'local', config: { command: 'npm test', timeoutSec: 60, maxRounds: 1 }, criteria: [], rounds: [], delivered: true, change: 'yes',
    check: { status: 'passed', origin: 'host', revision: 1, command: 'npm test', at: 1 },
    ...(state === 'confirmed' ? { confirmation: { revision: 1, at: 1, from: 'test_passed' } } : {})
  } as TeamTask, { hasCheck: true, canAutoCheck: true })
  for (const state of ['test_passed', 'verified', 'confirmed', 'pending'] as TaskState[]) {
    test(`${state}: o aceite do placar é o aceite que o cartão mostra`, () => {
      const v = card(state), a = acceptOf(state)
      if (a === 'automatic') assert.equal(v.title, 'Verificado')
      else if (a === 'human') assert.equal(v.title, 'Confirmado por você')
      else assert.ok(!['Verificado', 'Confirmado por você'].includes(v.title), v.title)
      if (state === 'test_passed') assert.match(v.lead ?? '', /Falta a sua conferência/)
      const o = out(state)
      assert.match(renderReport(scored([o], 'v2')), new RegExp(`\\| ${o.blind} \\|[^\\n]*\\| ${a === 'none' ? 'sem aceite' : a === 'automatic' ? 'aceite automático' : 'aceite humano'}`))
    })
  }
})

describe('POST-005 · pré-registro versionado', () => {
  test('v2 vigente; v1 guardado byte a byte com o mesmo hash dos manifestos antigos', () => {
    const v2 = JSON.parse(readFileSync(join(ROOT, 'eval', 'pilot', 'prereg.json'), 'utf8'))
    const v1Text = readFileSync(join(ROOT, 'eval', 'pilot', 'prereg-v1.json'), 'utf8')
    const v1 = JSON.parse(v1Text)
    assert.deepEqual([v1.v, v2.v, v2.metrics], [1, 2, 'v2'])
    assert.equal(v1.outcome.approved, 'Estado final do fluxo verified ou test_passed.')
    assert.equal(v2.previous.hash, preregHash(v1Text))
    // O desenho da coleta não muda: só a leitura do desfecho.
    for (const k of ['arms', 'ceilings', 'budget', 'randomization', 'gate']) assert.deepEqual(v2[k], v1[k], k)
  })
})
