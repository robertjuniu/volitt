// Contrato de aceite (src/shared/acceptance.ts): vocabulário do parecer, configuração do teste, avaliação da rodada
// e confirmação humana. Funções puras: o motor da interface e o processo principal usam as mesmas regras.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  candidateChange, candidateProblem, canConfirm, confirmTask, evaluateRound, observedChange, parseReview, readCheckConfig, statPaths, testFilesIn,
  withCandidateChanged, withLaterCheck,
  type CheckRecord, type Criterion, type ParsedReview, type TeamTask
} from '../src/shared/acceptance.ts'
import type { CandidateSummary } from '../src/shared/candidate.ts'

const ctx = { criteria: ['c1', 'check'], artifacts: ['impl-r2', 'check-r2', 'diff-r2'] }
const block = (j: unknown) => '```review\n' + (typeof j === 'string' ? j : JSON.stringify(j)) + '\n```'

describe('parseReview: um único bloco, vocabulário versionado', () => {
  test('v1 accept com critérios conhecidos é válido', () => {
    const r = parseReview('Tudo certo.\n\n' + block({ v: 1, decision: 'accept', criteria: ['c1', 'check'], findings: [] }), ctx)
    assert.deepEqual([r.status, r.protocol, r.decision, r.criteria], ['valid', 'v1', 'accept', ['c1', 'check']])
  })

  test('v1 revise com achado localizado é válido e vira texto para a escritora', () => {
    const r = parseReview(block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [{ criterionId: 'c1', artifactRef: 'diff-r2', observation: 'falta tratar zero' }] }), ctx)
    assert.equal(r.status, 'valid')
    assert.deepEqual(r.findings, ['c1 · diff-r2: falta tratar zero'])
  })

  // Os quatro exemplos do contrato (07): só o primeiro atende ao schema.
  const invalid: [string, string, ParsedReview['problem']][] = [
    ['revise sem achado', block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [] }), 'no_findings'],
    ['blocked sem motivo', block({ v: 1, decision: 'blocked', criteria: ['c1'], findings: [] }), 'no_reason'],
    ['decisão em prosa', 'Aprovado, pode seguir.', 'missing'],
    ['texto livre pedindo revisão', 'Please revise the result.', 'missing'],
    ['dois blocos', block({ decisao: 'corrigir', correcoes: ['a'] }) + block({ decisao: 'aprovado' }), 'duplicate'],
    ['bloco sem fechamento', '```review\n{"decisao":"aprovado"}', 'unterminated'],
    ['JSON quebrado', block('{decisao: aprovado}'), 'malformed'],
    ['enum por prefixo (legado)', block({ decisao: 'approved pending verification' }), 'unknown_decision'],
    ['enum por prefixo (v1)', block({ v: 1, decision: 'accept pending', criteria: ['c1'], findings: [] }), 'unknown_decision'],
    ['v1 com caixa diferente', block({ v: 1, decision: 'Accept', criteria: ['c1'], findings: [] }), 'unknown_decision'],
    ['versão principal desconhecida', block({ v: 2, decision: 'accept', criteria: ['c1'], findings: [] }), 'unknown_version'],
    ['campo a mais no v1', block({ decision: 'accept', criteria: ['c1'], findings: [], evidencias: ['x'] }), 'wrong_types'],
    ['critérios vazios', block({ v: 1, decision: 'accept', criteria: [], findings: [] }), 'wrong_types'],
    ['decisão com tipo errado (legado)', block({ decisao: ['aprovado'] }), 'wrong_types'],
    ['correções com tipo errado (legado)', block({ decisao: 'aprovado', correcoes: 'nada' }), 'wrong_types'],
    ['legado e v1 juntos', block({ decisao: 'aprovado', decision: 'accept' }), 'mixed_protocol'],
    ['critério de outra tarefa', block({ v: 1, decision: 'accept', criteria: ['c9'], findings: [] }), 'unknown_criterion'],
    ['evidência de outra revisão', block({ v: 1, decision: 'revise', criteria: ['c1'], findings: [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'x' }] }), 'foreign_evidence'],
    ['corrigir sem itens (legado)', block({ decisao: 'corrigir', correcoes: [] }), 'no_findings'],
    ['array no lugar do objeto', block('["aprovado"]'), 'wrong_types']
  ]
  for (const [name, text, problem] of invalid) {
    test(`inválido: ${name}`, () => {
      const r = parseReview(text, ctx)
      assert.equal(r.status, 'invalid')
      assert.equal(r.problem, problem)
      assert.equal(r.decision === 'accept', false, 'nunca um aceite')
    })
  }

  test('legado documentado: aprovado/approved são aceite e corrigir é revisão, por igualdade exata', () => {
    for (const w of ['aprovado', 'approved', ' Aprovado ', 'APPROVED']) assert.equal(parseReview(block({ decisao: w }), ctx).decision, 'accept', w)
    const r = parseReview(block({ decisao: 'corrigir', correcoes: ['tratar zero'], evidencias: ['teste'] }), ctx)
    assert.deepEqual([r.status, r.protocol, r.decision, r.findings, r.evidence], ['valid', 'legacy', 'revise', ['tratar zero'], ['teste']])
  })
})

describe('readCheckConfig', () => {
  test('campos ausentes recebem 600 s, 3 rodadas e 30 min de tempo total', () => {
    assert.deepEqual(readCheckConfig({ testCommand: 'npm test' }), { config: { command: 'npm test', timeoutSec: 600, maxRounds: 3, teamMinutes: 30 }, problems: [] })
    assert.deepEqual(readCheckConfig(undefined).config, { command: '', timeoutSec: 600, maxRounds: 3, teamMinutes: 30 })
  })

  test('valor antigo fora da faixa fica como está e volta como problema', () => {
    const r = readCheckConfig({ testCommand: 'npm test', testTimeoutSec: 7200, maxRounds: 9 })
    assert.deepEqual(r.config, { command: 'npm test', timeoutSec: 7200, maxRounds: 9, teamMinutes: 30 })
    assert.deepEqual(r.problems.map((p) => p.field), ['timeoutSec', 'maxRounds'])
  })

  test('tempo total da tarefa (E4 · T19): 1 a 240 min, inteiro, com ou sem comando', () => {
    assert.deepEqual(readCheckConfig({ teamMinutes: 1 }).problems, [])
    assert.deepEqual(readCheckConfig({ teamMinutes: 240 }).problems, [])
    for (const v of [0, 241, 2.5, '30']) assert.deepEqual(readCheckConfig({ teamMinutes: v }).problems, [{ field: 'teamMinutes', value: v }], String(v))
    assert.equal(readCheckConfig({ teamMinutes: 999 }).config.teamMinutes, 999, 'o valor salvo fica; a execução espera o ajuste')
  })

  test('limites: 1 a 3.600 s e 1 a 5 rodadas, inteiros; o tempo só importa com comando', () => {
    assert.deepEqual(readCheckConfig({ testCommand: 'x', testTimeoutSec: 1, maxRounds: 5 }).problems, [])
    assert.deepEqual(readCheckConfig({ testCommand: 'x', testTimeoutSec: 3600, maxRounds: 1 }).problems, [])
    assert.deepEqual(readCheckConfig({ testCommand: 'x', testTimeoutSec: 0, maxRounds: 0 }).problems.map((p) => p.field), ['timeoutSec', 'maxRounds'])
    assert.deepEqual(readCheckConfig({ testCommand: 'x', testTimeoutSec: 2.5, maxRounds: 3 }).problems.map((p) => p.field), ['timeoutSec'])
    assert.deepEqual(readCheckConfig({ testCommand: '', testTimeoutSec: 0, maxRounds: 3 }).problems, [])
  })

  test('comando em mais de uma linha é recusado', () => {
    assert.deepEqual(readCheckConfig({ testCommand: 'npm test\r\ndel x' }).problems.map((p) => p.field), ['command'])
  })
})

const check = (status: CheckRecord['status'], over: Partial<CheckRecord> = {}): CheckRecord => ({ status, origin: 'host', revision: 2, command: 'npm test', timeoutSec: 600, exitCode: status === 'passed' ? 0 : 1, at: 1, ...over })
const accept = (over: Partial<ParsedReview> = {}): ParsedReview => ({ status: 'valid', protocol: 'v1', decision: 'accept', findings: [], evidence: [], criteria: ['check'], ...over })
const crit: Criterion[] = [{ id: 'check', text: 'o comando "npm test" passa', source: 'check' }]
/** Candidato da rodada (E2): completo, só da tarefa, digest d1; o teste que passou rodou nele. */
const cand = { ok: true, complete: true, attribution: 'ok' as const, digest: 'd1', reviewed: 'd1' }
const base = { change: 'yes' as const, revision: 2, roundsLeft: 1, repeated: false, criteria: crit, coverage: { check: ['check'] }, candidate: cand }

describe('evaluateRound', () => {
  test('caso positivo com registro de evidências conhecido: parecer válido, critério coberto pelo check desta revisão e atribuição → Verificado', () => {
    const c = check('passed', { candidate: 'd1' })
    assert.equal(evaluateRound({ ...base, review: accept(), check: c, results: { check: c } }).state, 'verified')
  })

  test('sem candidato (pasta sem git, SSH), o mesmo caso é "teste passou", aguardando conferência', () => {
    const c = check('passed', { candidate: 'd1' })
    assert.equal(evaluateRound({ ...base, candidate: undefined, review: accept(), check: c, results: { check: c } }).state, 'test_passed')
  })

  test('teste sem vínculo com o candidato não chega a Verificado; vinculado a outra versão fica pendente', () => {
    const loose = check('passed')
    assert.equal(evaluateRound({ ...base, review: accept(), check: loose, results: { check: loose } }).state, 'test_passed')
    const other = check('passed', { candidate: 'd0' })
    assert.deepEqual(Object.values(evaluateRound({ ...base, review: accept(), check: other, results: { check: other } })).slice(1, 3), ['pending', 'candidate_changed'])
  })

  test('candidato incompleto, ilegível, concorrente ou sobreposto: pendente com motivo, com ou sem teste', () => {
    const cases = [
      [{ complete: false, attribution: 'none' as const }, 'diff_incomplete'],
      [{ ok: false, complete: false, attribution: 'none' as const, digest: '', reviewed: '' }, 'diff_incomplete'],
      [{ attribution: 'concurrent' as const }, 'concurrent_change'],
      [{ attribution: 'overlap' as const }, 'attribution_overlap']
    ] as const
    for (const [over, reason] of cases) {
      for (const c of [check('passed', { candidate: 'd1' }), check('not_configured')]) {
        const r = evaluateRound({ ...base, candidate: { ...cand, ...over }, review: accept(), check: c, results: { check: c } })
        assert.deepEqual([r.state, r.reason], ['pending', reason], `${JSON.stringify(over)} ${c.status}`)
      }
    }
  })

  test('parecer de outra versão do candidato fica só no histórico: pendente, candidate_changed', () => {
    const c = check('passed', { candidate: 'd2' })
    const r = evaluateRound({ ...base, candidate: { ...cand, digest: 'd2', reviewed: 'd1' }, review: accept(), check: c, results: { check: c } })
    assert.deepEqual([r.state, r.reason], ['pending', 'candidate_changed'])
  })

  test('falha do teste continua vetando, mesmo com o candidato sobreposto', () => {
    const c = check('failed', { candidate: 'd1' })
    assert.equal(evaluateRound({ ...base, roundsLeft: 0, candidate: { ...cand, attribution: 'overlap' }, review: accept(), check: c, results: { check: c } }).state, 'vetoed')
  })

  test('sem prova integral não há Verificado: parecer legado, critério sem verificador, check de outra revisão ou parecer que não cobre o critério', () => {
    const c = check('passed')
    const cases = [
      { review: accept({ protocol: 'legacy', criteria: [] }) },
      { criteria: [...crit, { id: 'c1', text: 'ficou bonito', source: 'plan' as const }] },
      { results: { check: check('passed', { revision: 1 }) } },
      { review: accept({ criteria: [] }) }
    ]
    for (const over of cases) assert.equal(evaluateRound({ ...base, review: accept(), check: c, results: { check: c }, ...over }).state, 'test_passed', JSON.stringify(over))
  })

  test('teste falho ou expirado veta com parecer favorável; com saldo, a falha volta à escritora', () => {
    for (const st of ['failed', 'timed_out'] as const) {
      const c = check(st)
      const go = evaluateRound({ ...base, review: accept(), check: c, results: { check: c } })
      assert.equal(go.next, 'continue')
      assert.match(go.corrections.join('\n'), /npm test/)
      const end = evaluateRound({ ...base, roundsLeft: 0, review: accept(), check: c, results: { check: c } })
      assert.deepEqual([end.state, end.reason], ['vetoed', 'round_limit'])
      // A mesma falha de novo, ainda com saldo ou na última rodada: para sem gastar outra chamada e diz por quê.
      for (const roundsLeft of [0, 1]) assert.equal(evaluateRound({ ...base, roundsLeft, repeated: true, review: accept(), check: c, results: { check: c } }).reason, 'no_new_information')
    }
  })

  test('teste interrompido veta sem nova rodada', () => {
    const c = check('cancelled')
    assert.deepEqual(evaluateRound({ ...base, review: accept(), check: c, results: {} }), { next: 'stop', state: 'vetoed', reason: undefined, corrections: [] })
  })

  test('parecer inválido fica pendente, mesmo com o teste passando', () => {
    const c = check('passed')
    const r = evaluateRound({ ...base, review: { status: 'invalid', problem: 'missing', findings: [], evidence: [], criteria: [] }, check: c, results: { check: c } })
    assert.deepEqual([r.next, r.state, r.reason], ['stop', 'pending', 'review_missing'])
  })

  test('correção válida: volta com saldo; sem saldo, pendente; sem informação nova, para antes de gastar o saldo', () => {
    const rv = accept({ decision: 'revise', findings: ['c1 · diff-r2: falta zero'] })
    const c = check('not_configured')
    assert.deepEqual(evaluateRound({ ...base, review: rv, check: c, results: {} }).corrections, ['c1 · diff-r2: falta zero'])
    assert.equal(evaluateRound({ ...base, roundsLeft: 0, review: rv, check: c, results: {} }).reason, 'round_limit')
    assert.equal(evaluateRound({ ...base, repeated: true, review: rv, check: c, results: {} }).reason, 'no_new_information')
  })

  test('sem teste: mudança entregue aguardando conferência; sem mudança, respondido', () => {
    const c = check('not_configured')
    assert.equal(evaluateRound({ ...base, review: accept(), check: c, results: {} }).state, 'delivered')
    assert.equal(evaluateRound({ ...base, change: 'unknown', review: accept(), check: c, results: {} }).state, 'delivered')
    assert.equal(evaluateRound({ ...base, change: 'no', review: accept(), check: c, results: {} }).state, 'answered')
  })

  test('teste que não rodou ou com arquivos de teste alterados: pendente com motivo', () => {
    const nr = check('not_run', { reason: 'script_changed' })
    assert.equal(evaluateRound({ ...base, review: accept(), check: nr, results: {} }).reason, 'check_script_changed')
    const ok = check('passed')
    assert.equal(evaluateRound({ ...base, testFilesChanged: true, review: accept(), check: ok, results: { check: ok } }).reason, 'test_files_changed')
  })
})

const task = (over: Partial<TeamTask> = {}): TeamTask => ({
  v: 1, id: 't1', goal: 'g', attempt: 1, revision: 2, state: 'delivered', createdAt: 0, updatedAt: 0, writer: 'Codex', reviewer: 'Claude', cwd: 'C:/p', connectionId: 'local',
  config: { command: '', timeoutSec: 600, maxRounds: 3 }, criteria: [{ id: 'c1', text: 'x', source: 'plan' }], rounds: [{ revision: 2 }], delivered: true,
  check: check('not_configured'), review: { ...accept({ protocol: 'legacy', criteria: [] }), revision: 2, by: 'Claude', at: 0 }, change: 'yes', ...over
})

describe('confirmação humana', () => {
  test('grava uma vez, para a revisão apresentada, com origem humana; sem registrar teste como passado', () => {
    const first = confirmTask(task(), 2, 100)
    assert.equal(first.applied, true)
    assert.deepEqual(first.task.confirmation, { by: 'human', at: 100, revision: 2, from: 'delivered' })
    assert.equal(first.task.check?.status, 'not_configured')
    const again = confirmTask(first.task, 2, 200)
    assert.equal(again.applied, false)
    assert.equal(again.task, first.task)
  })

  test('cartão de outra revisão, tarefa vetada, em andamento, superada ou sem entrega não confirma', () => {
    assert.equal(confirmTask(task(), 1, 1).applied, false)
    for (const over of [{ state: 'vetoed' as const, check: check('failed') }, { state: 'running' as const }, { state: 'superseded' as const }, { delivered: false },
      { state: 'pending' as const, reason: 'agent_failed' as const }, { state: 'interrupted' as const }, { state: 'answered' as const }]) {
      assert.equal(canConfirm(task(over)), false, JSON.stringify(over))
    }
  })

  test('pendências que cabem à pessoa (parecer inválido, script alterado, sem saldo) podem ser confirmadas', () => {
    for (const reason of ['review_missing', 'check_script_changed', 'round_limit', 'test_files_changed'] as const) assert.equal(canConfirm(task({ state: 'pending', reason })), true, reason)
  })

  test('teste rodado depois da entrega: falha veta, sucesso mostra o teste e mantém a conferência', () => {
    assert.equal(withLaterCheck(task(), check('failed', { later: true })).state, 'vetoed')
    const ok = withLaterCheck(task(), check('passed', { later: true }))
    assert.deepEqual([ok.state, ok.check?.status, ok.rounds[0].check?.status], ['test_passed', 'passed', 'passed'])
    assert.equal(canConfirm(ok), true)
  })
})

describe('candidato da tarefa (E2) na confirmação e depois dela', () => {
  const summary = (digest: string, over: Partial<CandidateSummary> = {}): CandidateSummary => ({
    v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.js', status: 'modified', sha: digest }], preexisting: 0, head: null,
    headMoved: false, indexChanged: false, digest, at: 0, ...over
  })

  test('a confirmação grava o digest do que a pessoa conferiu', () => {
    assert.equal(confirmTask(task({ candidate: summary('d1') }), 2, 9, 'd1').task.confirmation?.candidate, 'd1')
  })

  test('pasta mudou antes de confirmar: pendente, candidato atual; parecer e teste ficam como de outra versão', () => {
    const open = task({ state: 'test_passed', check: check('passed', { candidate: 'd1' }), candidate: summary('d1') })
    const changed = withCandidateChanged(open, summary('d2'), 50)
    assert.deepEqual([changed.state, changed.reason, changed.candidate?.digest, changed.check?.candidate], ['pending', 'candidate_changed', 'd2', 'd1'])
    // A decisão explícita sobre a versão atual continua possível; um teste falho dela veta.
    assert.equal(canConfirm(changed), true)
    assert.equal(confirmTask(changed, 2, 60, 'd2').task.confirmation?.candidate, 'd2')
    const later = withLaterCheck({ ...changed, review: { ...changed.review!, candidate: 'd1' } }, check('passed', { later: true, candidate: 'd2' }))
    assert.deepEqual([later.state, later.reason], ['pending', 'candidate_changed'])
    assert.equal(withLaterCheck(changed, check('failed', { later: true, candidate: 'd2' })).state, 'vetoed')
  })

  test('pasta mudou depois de confirmar: a confirmação fica, marcada como obsoleta (uma vez)', () => {
    const done = confirmTask(task({ candidate: summary('d1') }), 2, 9, 'd1').task
    const stale = withCandidateChanged(done, summary('d2'), 70)
    assert.deepEqual([stale.state, stale.stale, stale.candidate?.digest], ['confirmed', { at: 70 }, 'd1'])
    assert.equal(withCandidateChanged(stale, summary('d3'), 80), stale)
  })

  test('tarefa vetada, cancelada ou superada não muda', () => {
    for (const over of [{ state: 'vetoed' as const, check: check('failed') }, { state: 'cancelled' as const }, { state: 'superseded' as const }]) {
      const x = task({ ...over, candidate: summary('d1') })
      assert.equal(withCandidateChanged(x, summary('d2'), 1), x, over.state)
    }
  })

  test('candidateProblem e candidateChange', () => {
    assert.equal(candidateProblem(summary('d1')), undefined)
    assert.equal(candidateProblem(summary('d1', { complete: false, attribution: 'none' })), 'diff_incomplete')
    assert.equal(candidateProblem(summary('d1', { attribution: 'concurrent' })), 'concurrent_change')
    assert.equal(candidateProblem(summary('d1', { attribution: 'overlap' })), 'attribution_overlap')
    const none = summary('', { files: [] })
    assert.equal(candidateChange(summary('d1'), { tools: [], reported: [] }), 'yes')
    assert.equal(candidateChange(none, { tools: [], reported: [] }), 'no')
    // Escrita relatada sem nada na pasta, HEAD/índice mexidos ou lista incerta: não dá para dizer que nada mudou.
    assert.equal(candidateChange(none, { tools: [{ title: 'Write · .env', status: 'done' }], reported: [] }), 'unknown')
    assert.equal(candidateChange(none, { tools: [], reported: ['a.ts: x'] }), 'unknown')
    assert.equal(candidateChange({ ...none, headMoved: true }, { tools: [], reported: [] }), 'unknown')
    assert.equal(candidateChange({ ...none, indexChanged: true }, { tools: [], reported: [] }), 'unknown')
    assert.equal(candidateChange({ ...none, complete: false, attribution: 'none' }, { tools: [], reported: [] }), 'unknown')
  })
})

describe('observedChange, testFilesIn e statPaths', () => {
  test('diff, ferramenta de escrita ou relato de alteração contam como mudança', () => {
    assert.equal(observedChange({ gitOk: true, diff: ' a.ts | 1 +', tools: [], reported: [] }), 'yes')
    assert.equal(observedChange({ gitOk: true, diff: '', tools: [{ title: 'Edit · C:\\p\\a.ts', status: 'done' }], reported: [] }), 'yes')
    assert.equal(observedChange({ gitOk: false, diff: '', tools: [], reported: ['a.ts: x'] }), 'yes')
  })

  test('só leitura é explicação; comando que pode escrever sem diff visível é desconhecido', () => {
    assert.equal(observedChange({ gitOk: true, diff: '', tools: [{ title: 'Read · a.ts', status: 'done' }, { title: 'Bash · git status', status: 'done' }], reported: [] }), 'no')
    assert.equal(observedChange({ gitOk: true, diff: '', tools: [{ title: 'Bash · git commit -am x', status: 'done' }], reported: [] }), 'unknown')
    assert.equal(observedChange({ gitOk: true, diff: '', tools: [{ title: 'Edit · a.ts', status: 'error' }], reported: [] }), 'no')
  })

  test('arquivos de teste e de configuração do executor', () => {
    assert.deepEqual(testFilesIn(['src/soma.ts', 'tests/soma.test.ts', 'src/a.spec.tsx', 'conftest.py', 'pkg/x_test.go', 'package.json', 'docs/test.md']),
      ['tests/soma.test.ts', 'src/a.spec.tsx', 'conftest.py', 'pkg/x_test.go'])
  })

  test('statPaths lê os caminhos do git diff --stat, inclusive renomes', () => {
    assert.deepEqual(statPaths(' src/a.ts | 2 +-\n tests/{old.test.ts => new.test.ts} | 0\n 2 files changed\n'), ['src/a.ts', 'tests/new.test.ts'])
  })
})
