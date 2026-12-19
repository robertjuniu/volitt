// POST-019 e POST-021 (auditoria pós-implementação).
// POST-019: pela entrada real (runTeam), o caminho "Verificado" não é alcançado: o plano sempre cria critérios que só a
// pessoa confere. Esta versão fica no estado conservador e o cartão diz, critério a critério, quem confere; a alegação
// da revisora nunca vira cobertura.
// POST-021: a implementadora recebe a mesma política no app e no executor do piloto. Pedido claro: execução direta.
// Pedido ambíguo: pode perguntar sem alterar arquivos, e a pergunta não vira aprovação de implementação.
// Cobertura: motor de verdade com git e teste simulados pela ponte; construtor de prompt do executor do piloto.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { taskFacts, taskView } from '../src/renderer/src/task-view.ts'
import { canConfirm } from '../src/shared/acceptance.ts'
import { WRITER_POLICY, reviewPrompt } from '../src/shared/review-package.ts'
import { writerTaskPrompt } from '../eval/pilot/lib/executor.ts'
import { loadTask } from '../eval/pilot/lib/spec.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', dirty: [], complete: true, at: 1 }
let cand: any
const mkCand = (over: Record<string, unknown> = {}) => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff --git a/soma.ts b/soma.ts\n-  return a - b\n+  return a + b',
  diffTruncated: false, ...over
})
beforeEach(() => {
  resetApi(); pend = []; cand = mkCand()
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
  respond('gitCandidate', () => Promise.resolve(cand))
  respond('checkRun', ((req: any) => Promise.resolve({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"somar","instrucoes":["a+b"],"criterios":["soma certa","sem dependências"]}\n```'
const V1 = (decision: string, criteria: string[]) => '```review\n' + JSON.stringify({ v: 1, decision, criteria, findings: [] }) + '\n```'
const team = (): AppState => makeState({ profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 2, criteria: 'npm test passa.' } as any)],
  conversations: [makeConv({ profileId: 'p1', target: 'team' })] })
const taskOf = (s: AppState) => (s.conversations[0] as any).tasks.at(-1)

async function oneRound(goal: string, writerReply: string, review: (ids: string[]) => string) {
  const m = mountEngine(team())
  m.engine.runTeam('c1', goal)
  await tick(); pend.shift()!.done(HANDOFF)
  await tick()
  const writer = pend.shift()!
  writer.done(writerReply)
  await tick(30)
  const ids = taskOf(m.state()).criteria.map((c: any) => c.id)
  pend.shift()!.done(review(ids))
  await tick(30)
  return { ...m, writerPrompt: writer.req.prompt as string }
}

describe('POST-019: conclusão automática integral não é alcançada pela entrada real', () => {
  test('plano + teste verde + parecer que diz cobrir tudo: "Teste passou", e o cartão diz quem confere cada critério', async () => {
    const { state } = await oneRound('somar', 'feito', (ids) => V1('accept', ids))
    const tk = taskOf(state())
    assert.equal(tk.state, 'test_passed', 'a alegação da revisora não vira cobertura')
    const fact = taskFacts(tk).find((f) => f.label === 'Critérios')
    assert.ok(fact, 'o cartão lista os critérios')
    assert.match(fact!.value, /1 de 4 conferido pelo app/)
    // REV-004: a contagem e o texto vêm do teste observado (passou nesta versão), não só do comando configurado.
    assert.match(fact!.detail ?? '', /check · .*: o app rodou o teste e ele passou nesta versão/)
    assert.match(fact!.detail ?? '', /c1 · soma certa: sua conferência/)
    assert.match(fact!.detail ?? '', /nesta versão, o app não conclui sozinho/)
    assert.equal(canConfirm(tk), true, 'a pessoa confere e confirma')
  })
})

describe('POST-021: mesma política para a implementadora no app e no piloto', () => {
  test('o prompt da implementadora no app e o do executor levam a mesma política, sem proibir perguntas', async () => {
    const { writerPrompt } = await oneRound('somar', 'feito', (ids) => V1('accept', ids))
    const pilot = writerTaskPrompt(loadTask('eval/pilot/tasks/R2').spec)
    for (const p of [writerPrompt, pilot]) {
      assert.ok(p.includes(WRITER_POLICY), 'a política compartilhada está no despacho')
      assert.doesNotMatch(p, /não faça perguntas/)
    }
    assert.match(WRITER_POLICY, /pergunte/)
    assert.match(reviewPrompt({ head: 'h', criteria: [], refs: [], evidence: '', inLang: '', round: 1 }), /perguntou algo que só a pessoa pode decidir/)
  })

  test('R2 no app: a implementadora pergunta e não muda arquivos → resposta sem alteração, nada a confirmar como implementação', async () => {
    cand = mkCand({ files: [], digest: 'd0', stat: '', diff: '' })
    const { state } = await oneRound('Remova o campo antigo do formato de exportação em src/export.mjs.',
      'Há dois campos marcados como obsoletos (legacyId e oldName). Qual deles devo remover, ou os dois?', (ids) => V1('accept', ids))
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.change, tk.check?.status], ['answered', 'no', 'not_run'])
    assert.equal(canConfirm(tk), false)
    assert.equal(callsTo('checkRun').length, 0, 'uma pergunta não dispara o teste')
    assert.equal(taskView(tk, { hasCheck: true, canAutoCheck: true }).title, 'Respondido · sem alteração de código')
  })

  test('controle: tarefa clara segue direto, uma rodada, sem etapa a mais', async () => {
    const { state } = await oneRound('somar', 'feito', (ids) => V1('accept', ids))
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.revision, callsTo('run').filter(([r]) => r.task?.role === 'writer').length], ['test_passed', 1, 1])
  })
})
