// Pesquisa de produto (E6 · T27): registro estrito, sem texto livre, guardado pelo consentimento, e a regra de
// triagem do doc 03 §4 com denominadores. Cobertura: funções puras sobre o exemplo fictício e estudos montados aqui.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { analyzeStudy, renderProductReport, studyProblems, type FollowUp, type Participant, type Study, type Trial } from '../eval/product/registro.ts'

const exemplo = (): Study => JSON.parse(readFileSync(join(import.meta.dirname, '..', 'eval', 'product', 'exemplo.json'), 'utf8'))

const trial = (tool: 'volitt' | 'habitual', task: 'T1' | 'T2', position: 1 | 2, o: Partial<Trial> = {}): Trial => ({
  tool, task, position, correctDecision: true, secondsToDecision: 200, neededHelp: false, falseAccept: false,
  identifiedAuthor: true, identifiedCheckState: true, understoodDataDestinations: true, gaveUp: false, ...o
})
const follow = (o: Partial<FollowUp> = {}): FollowUp => ({
  days: 14, returnedUnprompted: false, realTasks: 0, modes: [], valueReported: 'nenhum', concreteReviewSaving: false,
  abandonReason: null, setupCostOverBenefit: false, willingnessToPay: 'nao_perguntado', ...o
})
const person = (n: number, o: Partial<Participant> = {}): Participant => ({
  id: `P${String(n).padStart(2, '0')}`, status: 'concluiu',
  consent: { session: true, notes: true, followUp: true, date: '2026-12-01', withdrawn: false },
  profile: { clis: 1, reviewHabit: 'as_vezes' }, discovery: null,
  trials: [trial('volitt', 'T1', 1), trial('habitual', 'T2', 2)], followUp: follow(), ...o
})
const study = (participants: Participant[]): Study => ({ format: 'volitt.product-research', v: 1, ficticio: true, startedAt: '2026-12-01', followUpDays: 14, participants })
const back = (valueReported: FollowUp['valueReported'], concreteReviewSaving = false) => follow({ returnedUnprompted: true, realTasks: 2, modes: ['solo'], valueReported, concreteReviewSaving })

describe('registro da pesquisa de produto', () => {
  test('o exemplo fictício é válido e se declara fictício', () => {
    const s = exemplo()
    assert.deepEqual(studyProblems(s), [])
    const a = analyzeStudy(s)
    assert.equal(a.ficticio, true)
    assert.match(renderProductReport(a), /Dados fictícios/)
    assert.deepEqual(a.selection, { listed: 7, noShow: 1, withdrawn: 1, noConsent: 0, gaveUpInSession: 1, observed: 5, followUpConsented: 4, followUpDone: 4 })
    assert.equal(a.tools.volitt.n, 5)
    assert.equal(a.tools.volitt.identifiedCheckState, 3)
    assert.equal(a.tools.habitual.falseAccept, 1)
    assert.equal(a.paired.n, 4, 'quem desistiu fica fora dos pares')
    assert.equal(a.triage.rule, 'ampliar_recrutamento')
  })

  test('o consentimento manda no que pode ser registrado', () => {
    const cases: [(s: any) => void, RegExp][] = [
      [(s) => { s.participants[3].consent.notes = false }, /sem consentimento para sessão e notas/],
      [(s) => { s.participants[3].followUp = s.participants[0].followUp }, /sem consentimento para o acompanhamento/],
      [(s) => { s.participants[4].trials = s.participants[0].trials }, /dados precisam ser descartados/],
      [(s) => { s.participants[4].consent.withdrawn = false }, /sem consent.withdrawn/],
      [(s) => { s.participants[6].discovery = s.participants[0].discovery }, /não compareceu|sem consentimento/],
      [(s) => { s.participants[0].consent.date = null }, /consentimento sem data/]
    ]
    for (const [edit, problem] of cases) {
      const s = exemplo()
      edit(s)
      const ps = studyProblems(s)
      assert.ok(ps.some((p) => problem.test(p)), `${problem}: ${ps.join(' | ')}`)
    }
  })

  test('sem texto livre, nome ou dado incoerente', () => {
    const cases: [(s: any) => void, RegExp][] = [
      [(s) => { s.participants[0].comentario = 'disse que o patch do cliente X estava errado' }, /campo não previsto "comentario"/],
      [(s) => { s.participants[0].followUp.abandonReason = 'achou confuso' }, /fora da lista/],
      [(s) => { s.participants[0].id = 'Ana' }, /nunca nome ou contato/],
      [(s) => { s.participants[1].id = 'P01' }, /repetido/],
      [(s) => { s.participants[0].trials[1].falseAccept = true; s.participants[0].trials[1].correctDecision = true }, /falso aceite é decisão incorreta/],
      [(s) => { s.participants[0].trials[1].tool = 'volitt' }, /uma tarefa na Volitt e uma no fluxo habitual/],
      [(s) => { s.participants[0].trials.pop() }, /duas tarefas/],
      [(s) => { s.participants[2].followUp.realTasks = 3 }, /sem retorno, não há tarefas reais/],
      [(s) => { s.participants[1].followUp.concreteReviewSaving = true }, /exige valor relatado/],
      [(s) => { s.extra = 1 }, /campo não previsto "extra"/]
    ]
    for (const [edit, problem] of cases) {
      const s = exemplo()
      edit(s)
      const ps = studyProblems(s)
      assert.ok(ps.some((p) => problem.test(p)), `${problem}: ${ps.join(' | ')}`)
    }
  })
})

describe('triagem (doc 03 §4)', () => {
  test('maioria sem identificar o estado do teste: refazer a interface, antes de olhar o retorno', () => {
    const miss = (n: number) => person(n, { trials: [trial('volitt', 'T1', 1, { identifiedCheckState: false }), trial('habitual', 'T2', 2)], followUp: back('revisao', true) })
    const a = analyzeStudy(study([miss(1), miss(2), person(3, { followUp: back('revisao', true) })]))
    assert.equal(a.triage.rule, 'refazer_interface')
    assert.match(a.triage.reasons[0], /2 de 3/)
  })

  test('metade volta sem lembrete com economia concreta pela revisão: ampliar', () => {
    const a = analyzeStudy(study([person(1, { followUp: back('revisao', true) }), person(2, { followUp: back('ambos', true) }), person(3), person(4)]))
    assert.equal(a.triage.rule, 'ampliar_recrutamento')
    assert.equal(a.followUp.returnedWithReviewSaving, 2)
    assert.equal(a.followUp.n, 4)
  })

  test('só a organização retém: reposicionar', () => {
    const a = analyzeStudy(study([person(1, { followUp: back('organizacao') }), person(2, { followUp: back('organizacao') }), person(3), person(4)]))
    assert.equal(a.triage.rule, 'reposicionar')
  })

  test('ninguém volta: reduzir escopo', () => {
    const a = analyzeStudy(study([person(1), person(2, { followUp: follow({ abandonReason: 'configuracao', setupCostOverBenefit: true }) })]))
    assert.equal(a.triage.rule, 'reduzir_escopo')
    assert.equal(a.followUp.abandon.configuracao, 1)
    assert.equal(a.followUp.setupOverBenefit, 1)
  })

  test('nenhuma regra dispara: inconclusivo', () => {
    const a = analyzeStudy(study([person(1, { followUp: back('revisao', true) }), person(2, { followUp: back('organizacao') }), person(3), person(4)]))
    assert.equal(a.triage.rule, 'inconclusivo')
  })

  test('sem tarefas nem acompanhamento: sem dados; denominador zero aparece como n/d', () => {
    const a = analyzeStudy(study([person(1, { trials: [], followUp: null, consent: { session: true, notes: true, followUp: false, date: '2026-12-01', withdrawn: false } })]))
    assert.equal(a.triage.rule, 'sem_dados')
    assert.match(renderProductReport(a), /Decisão correta \| n\/d \| n\/d/)
  })
})
