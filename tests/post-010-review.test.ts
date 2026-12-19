// POST-010 (auditoria pós-implementação): parecer novo sem versão, ou com decisão que contradiz os achados, não avança.
// Matriz do parser (regras reais de src/shared/acceptance.ts) e a mesma rodada pelo motor da Equipe (entrada do app),
// com o git e o teste do projeto simulados pela ponte. Formas legadas documentadas mantêm o comportamento.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { parseReview, type ParsedReview } from '../src/shared/acceptance.ts'
import { reviewPrompt } from '../src/shared/review-package.ts'
import type { AppState } from '../src/renderer/src/state.ts'
import { taskFacts } from '../src/renderer/src/task-view.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const ctx = { criteria: ['c1', 'check'], artifacts: ['impl-r1', 'check-r1', 'diff-r1'] }
const block = (j: unknown) => '```review\n' + JSON.stringify(j) + '\n```'
const finding = { criterionId: 'c1', artifactRef: 'diff-r1', observation: 'a soma de negativos está errada' }

describe('POST-010: parser', () => {
  const invalid: [string, string, ParsedReview['problem']][] = [
    ['v1 sem versão (accept)', block({ decision: 'accept', criteria: ['c1'], findings: [] }), 'no_version'],
    ['v1 sem versão (revise)', block({ decision: 'revise', criteria: ['c1'], findings: [finding] }), 'no_version'],
    ['versão como texto', block({ v: '1', decision: 'accept', criteria: ['c1'], findings: [] }), 'unknown_version'],
    ['versão futura', block({ v: 2, decision: 'accept', criteria: ['c1'], findings: [] }), 'unknown_version'],
    ['accept com achado que pede correção', block({ v: 1, decision: 'accept', criteria: ['c1'], findings: [finding] }), 'contradictory'],
    ['revise sem achados', block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [] }), 'no_findings'],
    ['blocked vazio', block({ v: 1, decision: 'blocked', criteria: ['c1'], findings: [] }), 'no_reason'],
    ['legado aprovado com correções', block({ decisao: 'aprovado', correcoes: ['tratar zero'] }), 'contradictory'],
    ['legado com campo fora da lista', block({ decisao: 'aprovado', nota: 'x' }), 'wrong_types']
  ]
  for (const [name, text, problem] of invalid) {
    test(`pendente: ${name}`, () => {
      const r = parseReview(text, ctx)
      assert.deepEqual([r.status, r.problem], ['invalid', problem])
      assert.notEqual(r.decision, 'accept', 'nunca um aceite')
    })
  }

  test('controle: v1 completo e as formas legadas PT/EN documentadas continuam válidas', () => {
    assert.deepEqual(pick(parseReview(block({ v: 1, decision: 'accept', criteria: ['c1'], findings: [] }), ctx)), ['valid', 'accept'])
    assert.deepEqual(pick(parseReview(block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [finding] }), ctx)), ['valid', 'revise'])
    assert.deepEqual(pick(parseReview(block({ v: 1, decision: 'blocked', criteria: ['c1'], findings: [], reason: 'falta o arquivo' }), ctx)), ['valid', 'blocked'])
    for (const w of ['aprovado', 'approved', 'APPROVED']) assert.deepEqual(pick(parseReview(block({ decisao: w, correcoes: [], evidencias: ['ok'] }), ctx)), ['valid', 'accept'], w)
    assert.deepEqual(pick(parseReview(block({ decisao: 'corrigir', correcoes: ['tratar zero'] }), ctx)), ['valid', 'revise'])
  })

  test('o pedido de parecer descreve as duas regras e o exemplo as cumpre', () => {
    const p = reviewPrompt({ head: 'h', criteria: [{ id: 'c1', text: 'x', source: 'plan' }], refs: ['diff-r1'], evidence: '', inLang: '', round: 1 })
    assert.match(p, /"v": 1/)
    assert.match(p, /"accept".{0,80}"findings" vazio/)
    const example = p.slice(p.lastIndexOf('```review'))
    assert.equal(parseReview(example, { criteria: ['c1'], artifacts: ['diff-r1'] }).status, 'valid')
  })
})
const pick = (r: ParsedReview) => [r.status, r.decision]

// ---------- Motor da Equipe: a mesma rodada pela entrada do app ----------

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', dirty: [], complete: true, at: 1 }
const CAND = {
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff --git a/soma.ts b/soma.ts\n-  return a - b\n+  return a + b',
  diffTruncated: false
}

beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(CAND) as any)
  respond('checkRun', ((req: any) => Promise.resolve({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"x","instrucoes":["fazer x"],"criterios":["x feito"]}\n```'
const team = () => makeState({ profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 2 })], conversations: [makeConv({ profileId: 'p1', target: 'team' })] })
const taskOf = (s: AppState) => (s.conversations[0] as any).tasks?.at(-1)

async function round(review: string) {
  const before = callsTo('run').length
  const m = mountEngine(team())
  m.engine.runTeam('c1', 'objetivo')
  await tick(); pend.shift()!.done(HANDOFF)
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  const refs = /IDs para "artifactRef"\): (.*)/.exec(pend[0]?.req.prompt ?? '')?.[1]
  pend.shift()!.done(review)
  await tick(30)
  return { ...m, refs, writes: callsTo('run').slice(before).filter(([r]) => r.task?.role === 'writer').length }
}

describe('POST-010: rodada da Equipe', () => {
  test('parecer sem versão: a tarefa fica pendente com o motivo, sem "Teste passou" nem nova escrita', async () => {
    const { state, writes } = await round(block({ decision: 'accept', criteria: ['c1', 'check'], findings: [] }))
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'review_no_version'])
    assert.equal(writes, 1)
    const fact = taskFacts(tk).find((f) => f.label === 'Revisão')
    assert.match(fact?.value ?? '', /não diz a versão/)
  })

  test('accept com objeção localizada: pendente, a objeção fica no cartão e nada é concluído', async () => {
    const { state, writes, refs } = await round(block({ v: 1, decision: 'accept', criteria: ['c1', 'check'], findings: [finding] }))
    assert.match(refs ?? '', /diff-r1/)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'review_contradictory'])
    assert.equal(writes, 1, 'a escritora não recebe uma correção que a revisora não pediu')
    const fact = taskFacts(tk).find((f) => f.label === 'Revisão')
    assert.match(fact?.value ?? '', /aprovou e apontou um problema/)
    assert.match(fact?.detail ?? '', /a soma de negativos está errada/)
  })

  test('controle: accept v1 sem achados termina em "Teste passou"; revise v1 volta à escritora', async () => {
    const a = await round(block({ v: 1, decision: 'accept', criteria: ['c1', 'check'], findings: [] }))
    assert.equal(taskOf(a.state()).state, 'test_passed')
    const r = await round(block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [finding] }))
    assert.equal(r.writes, 2, 'a correção volta à escritora numa nova rodada')
    assert.match(pend[0]?.req.prompt ?? '', /a soma de negativos está errada/)
  })
})
