// POST-006 (auditoria pós-implementação): a cobertura incompleta do Git não pode sumir no candidato.
// E: repositório nascente com a e b; as duas capturas limitadas a um arquivo; a tarefa apaga b, que ficou fora da foto.
// A exclusão tem de ficar indeterminada, nunca "nenhuma alteração". E2: arquivo novo de 9.000 bytes de texto: o corte
// do conteúdo no diff vira marca estruturada, guardada no resumo da tarefa, e a revisão e o cartão dizem o que ficou de
// fora. Controles: base completa (a exclusão aparece), corte do diff inteiro, arquivo grande, stage e renome.
// Cobertura: git real (repositórios nascentes, sem commit; o renome num clone raso deste repositório), o main
// (captureSnapshot/captureCandidate) e o motor (useEngine) com o IPC do git ligado a essas mesmas funções.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { CANDIDATE_LIMITS, captureCandidate, captureSnapshot, type CandidateLimits } from '../src/main/candidate.ts'
import { summarize } from '../src/shared/candidate.ts'
import { candidateChange, candidateProblem, type TeamTask } from '../src/shared/acceptance.ts'
import { candidateText } from '../src/renderer/src/engine.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

type T = { after: (fn: () => void) => void }
const tmp = (t: T) => {
  const dir = mkdtempSync(join(tmpdir(), 'volitt-p006-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', encoding: 'utf8' })
/** Repositório sem commits: `files` ficam só na pasta (não rastreados); `staged` entram no índice. Nenhum commit. */
function nascent(t: T, files: Record<string, string> = {}, staged: Record<string, string> = {}) {
  const dir = tmp(t)
  git(dir, 'init', '-q')
  for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, f), body)
  for (const [f, body] of Object.entries(staged)) { writeFileSync(join(dir, f), body); git(dir, 'add', '--', f) }
  return dir
}
/** Clone raso deste repositório: histórico que já existe, nenhum commit criado. */
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
function history(t: T) {
  const dir = tmp(t)
  try { execFileSync('git', ['clone', '-q', '--depth', '1', '--no-tags', pathToFileURL(repoRoot).href, dir], { stdio: 'pipe' }) } catch { return null }
  return dir
}
const ONE: CandidateLimits = { ...CANDIDATE_LIMITS, maxFiles: 1 }
/** 9.000 bytes de texto (acima dos 8.000 caracteres que o diff mostra de um arquivo novo). */
const LONG = ('linha de texto comum, sem nada de especial ' + '.'.repeat(45) + '\n').repeat(100)
const noTools = { tools: [], reported: [] }

describe('POST-006 · E: a foto da base incompleta acompanha o candidato', () => {
  test('E: b fica fora da foto e é apagada: a exclusão fica indeterminada, nunca "sem mudança"', async (t) => {
    const dir = nascent(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const base = await captureSnapshot(dir, ONE)
    assert.deepEqual([base.ok, base.complete, base.dirty.map((f) => f.path)], [true, false, ['a.txt']])
    unlinkSync(join(dir, 'b.txt'))
    const c = await captureCandidate(base, ONE)
    assert.deepEqual([c.ok, c.complete, c.attribution, c.files.length], [true, false, 'none', 0])
    assert.match(c.baseGap ?? '', /mais de 1 arquivos/)
    assert.equal(candidateChange(c, noTools), 'unknown')
    assert.equal(candidateProblem(c), 'diff_incomplete')
    assert.match(candidateText(c), /foto da pasta antes da tarefa ficou incompleta/)
    assert.equal(summarize(c).baseGap, c.baseGap, 'a marca fica no resumo guardado na tarefa')
  })

  test('controle: base completa: a mesma exclusão aparece e a lista fica completa', async (t) => {
    const dir = nascent(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const base = await captureSnapshot(dir)
    assert.equal(base.complete, true)
    unlinkSync(join(dir, 'b.txt'))
    const c = await captureCandidate(base)
    assert.deepEqual([c.complete, c.baseGap, c.files.map((f) => [f.path, f.status])], [true, undefined, [['b.txt', 'restored']]])
    assert.equal(candidateChange(c, noTools), 'yes')
  })

  test('controle: arquivo grande além do limite de leitura deixa a lista incompleta com o motivo (a base estava completa)', async (t) => {
    const dir = nascent(t)
    const base = await captureSnapshot(dir)
    writeFileSync(join(dir, 'grande.txt'), LONG)
    const c = await captureCandidate(base, { ...CANDIDATE_LIMITS, maxBytes: 1000 })
    assert.deepEqual([c.complete, c.attribution, c.baseGap], [false, 'none', undefined])
    assert.match(c.detail ?? '', /grande\.txt: limite de leitura/)
    assert.match(candidateText(c), /lista incompleta/)
  })
})

describe('POST-006 · E2: o que ficou fora do diff vira marca', () => {
  test('E2: arquivo novo de 9.000 bytes: o corte fica marcado, no resumo e no texto da revisão', async (t) => {
    const dir = nascent(t)
    const base = await captureSnapshot(dir)
    writeFileSync(join(dir, 'longo.txt'), LONG)
    const c = await captureCandidate(base)
    assert.deepEqual([c.complete, c.attribution, c.diffTruncated], [true, 'ok', false])
    assert.match(c.diff, /arquivo cortado/)
    assert.deepEqual(c.diffOmitted, { files: ['longo.txt'], cut: false })
    assert.deepEqual(summarize(c).diffOmitted, { files: ['longo.txt'], cut: false })
    assert.match(candidateText(c), /não traz o conteúdo inteiro destes arquivos: longo\.txt/)
  })

  test('controle: corte do diff inteiro também fica marcado e avisado', async (t) => {
    const dir = nascent(t)
    const base = await captureSnapshot(dir)
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), `${'linha\n'.repeat(50)}${i}\n`)
    const c = await captureCandidate(base, { ...CANDIDATE_LIMITS, diffChars: 200 })
    assert.deepEqual([c.complete, c.diffTruncated, c.diffOmitted?.cut], [true, true, true])
    assert.equal(summarize(c).diffOmitted?.cut, true)
    assert.match(candidateText(c), /o diff abaixo foi cortado no limite/)
  })

  test('controle: arquivo novo curto não leva marca de omissão', async (t) => {
    const dir = nascent(t)
    const base = await captureSnapshot(dir)
    writeFileSync(join(dir, 'curto.txt'), 'pouco\n')
    const c = await captureCandidate(base)
    assert.deepEqual([c.complete, c.diffOmitted, c.baseGap], [true, undefined, undefined])
  })
})

describe('POST-006 · controles: stage e renome', () => {
  test('stage: mudança no índice mexida pela tarefa continua completa e sem marcas', async (t) => {
    const dir = nascent(t, {}, { 'a.txt': 'a\n' })
    const base = await captureSnapshot(dir)
    writeFileSync(join(dir, 'a.txt'), 'a2\n')
    const c = await captureCandidate(base)
    assert.deepEqual([c.complete, c.attribution, c.baseGap, c.diffOmitted], [true, 'overlap', undefined, undefined])
  })

  test('renome identificado pelo conteúdo num histórico existente: completo e sem marcas', async (t) => {
    const dir = history(t)
    if (!dir) return
    const base = await captureSnapshot(dir)
    renameSync(join(dir, 'README.md'), join(dir, 'LEIA-ME.md'))
    const c = await captureCandidate(base)
    assert.deepEqual([c.complete, c.attribution, c.baseGap, c.diffOmitted], [true, 'ok', undefined, undefined])
    assert.deepEqual(c.files.map((f) => [f.status, f.from, f.path]), [['renamed', 'README.md', 'LEIA-ME.md']])
  })
})

// ---------- Pelo motor: o IPC do git ligado ao main real ----------
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const until = async (cond: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error('tempo esgotado esperando o motor'); await new Promise((r) => setTimeout(r, 20)) }
}
const wire = (limits: CandidateLimits) => {
  respond('gitSnapshot', ((cwd: string) => captureSnapshot(cwd, limits)) as any)
  respond('gitCandidate', ((base: any) => captureCandidate(base, limits)) as any)
}
beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
})
const stateAt = (dir: string, solo: boolean): AppState => {
  const s = makeState({ profiles: [makeProfile({ path: dir, maxRounds: 1 })], conversations: [makeConv({ profileId: 'p1', target: 'team', path: dir })] })
  return solo ? { ...s, conversations: s.conversations.map((c) => ({ ...c, autoReview: false })) } : s
}
const taskOf = (s: AppState) => s.conversations[0].tasks!.at(-1)! as TeamTask
const roleOf = (role: string) => callsTo('run').map((c) => c[0]).filter((r: any) => r.task?.role === role)
const HANDOFF = '```handoff\n{"objetivo":"mexer nos arquivos","instrucoes":["fazer"],"criterios":["feito"]}\n```'
const ACCEPT = '```review\n' + JSON.stringify({ v: 1, decision: 'accept', criteria: ['c1'], findings: [] }) + '\n```'
const factOf = (tk: TeamTask, label: string) => taskView(tk, { hasCheck: false, canAutoCheck: true }).facts.find((f) => f.label === label)

describe('POST-006 · pelo motor (IPC do git ligado ao main real)', () => {
  test('E: a implementadora apaga b, que estava fora da foto: o cartão não diz "nenhuma alteração" e explica a foto incompleta', async (t) => {
    const dir = nascent(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' })
    wire(ONE)
    const m = mountEngine(stateAt(dir, true))
    const run = m.engine.runTeam('c1', 'apagar b')
    await until(() => pend.length > 0)
    unlinkSync(join(dir, 'b.txt'))
    pend.shift()!.done('apaguei b.txt')
    await run
    await until(() => !!taskOf(m.state())?.delivered)
    const tk = taskOf(m.state())
    assert.equal(tk.change, 'unknown')
    assert.equal(tk.candidate?.complete, false)
    const alt = factOf(tk, 'Alteração')!
    assert.doesNotMatch(alt.value, /nenhuma alteração/)
    assert.equal(alt.tone, 'warn')
    assert.match(alt.detail ?? '', /foto da pasta antes da tarefa ficou incompleta/)
  })

  test('E2 com revisora: o pacote da revisão e o cartão dizem que o conteúdo de longo.txt foi cortado', async (t) => {
    const dir = nascent(t)
    wire(CANDIDATE_LIMITS)
    const m = mountEngine(stateAt(dir, false))
    const run = m.engine.runTeam('c1', 'criar longo.txt')
    await until(() => pend.length > 0)
    pend.shift()!.done(HANDOFF)
    await until(() => roleOf('writer').length > 0 && pend.length > 0)
    writeFileSync(join(dir, 'longo.txt'), LONG)
    pend.shift()!.done('criei longo.txt')
    await until(() => roleOf('review').length > 0 && pend.length > 0)
    assert.match(roleOf('review')[0].prompt, /não traz o conteúdo inteiro destes arquivos: longo\.txt/)
    pend.shift()!.done(ACCEPT)
    await run
    const tk = taskOf(m.state())
    assert.deepEqual(tk.candidate?.diffOmitted, { files: ['longo.txt'], cut: false })
    assert.match(factOf(tk, 'Alteração')?.detail ?? '', /o diff desta versão não mostra o conteúdo inteiro de: longo\.txt/)
    assert.match(factOf(tk, 'Revisão')?.detail ?? '', /feita com o diff incompleto/)
  })
})
