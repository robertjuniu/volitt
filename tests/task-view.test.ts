// Cartão da tarefa em equipe (src/renderer/src/task-view.ts): o título vem do estado do contrato, cada fato traz a
// sua origem e as ações seguem as regras do aceite. O componente React só desenha isto (o .tsx não carrega aqui).
import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { setLang } from '../src/shared/i18n.ts'
import { confirmTask, type CheckRecord, type ParsedReview, type TeamTask } from '../src/shared/acceptance.ts'
import type { CandidateSummary } from '../src/shared/candidate.ts'
import { taskHeadline, taskReasonText, taskView } from '../src/renderer/src/task-view.ts'
import { activityFeed } from '../src/renderer/src/activity-feed.ts'

const check = (status: CheckRecord['status'], over: Partial<CheckRecord> = {}): CheckRecord =>
  ({ status, origin: 'host', revision: 2, command: 'npm test', timeoutSec: 600, exitCode: status === 'passed' ? 0 : status === 'failed' ? 1 : undefined, at: 1, ...over })
const accept = (over: Partial<ParsedReview> = {}): ParsedReview => ({ status: 'valid', protocol: 'legacy', decision: 'accept', findings: [], evidence: [], criteria: [], ...over })
const task = (over: Partial<TeamTask> = {}): TeamTask => ({
  v: 1, id: 't1', goal: 'Somar dois números', attempt: 1, revision: 2, state: 'delivered', createdAt: 0, updatedAt: 0, writer: 'Codex', reviewer: 'Claude',
  cwd: 'C:/proj', connectionId: 'local', config: { command: '', timeoutSec: 600, maxRounds: 3 }, criteria: [], rounds: [], delivered: true,
  change: 'yes', diffStat: ' soma.js | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)', review: { ...accept(), revision: 2, by: 'Claude', at: 0 },
  // Toda tarefa nova grava o vínculo no início (revalidação de POST-002); sem ele, o cartão pede a reconciliação.
  // A tarefa nova também grava a assinatura da configuração efetiva (REV-002); sem ela, continuar pede reconciliação.
  bind: { coordinator: 0, agents: ['claude', 'codex'], connectionId: 'local', cwds: ['C:/proj', 'C:/proj'], config: 'cfg-teste' }, ...over
})
const local = { hasCheck: false, canAutoCheck: true }

afterEach(() => setLang('pt'))

describe('taskView', () => {
  test('mudança sem teste: entregue para conferência; oferece configurar o teste e confirmar manualmente', () => {
    const v = taskView(task(), local)
    assert.equal(v.title, 'Alteração entregue · aguardando conferência')
    assert.equal(v.canConfirm, true)
    assert.equal(v.check, 'configure')
    assert.deepEqual(v.facts.find((f) => f.label === 'Teste'), { label: 'Teste', origin: 'app', value: 'Teste não configurado', tone: 'warn' })
    assert.equal(taskView(task(), { ...local, hasCheck: true }).check, 'run')
  })

  test('confirmado por você: registra a origem humana e não diz que o teste passou', () => {
    const { task: done } = confirmTask(task(), 2, 5)
    const v = taskView(done, local)
    assert.equal(v.title, 'Confirmado por você')
    assert.match(v.lead!, /não foi marcado como passado/)
    assert.equal(v.canConfirm, false)
    assert.equal(v.check, null)
    assert.equal(v.facts.find((f) => f.label === 'Teste')?.value, 'Teste não configurado')
    assert.deepEqual(v.facts.find((f) => f.label === 'Conferência'), { label: 'Conferência', origin: 'you', tone: 'ok', value: 'confirmada na rodada 2' })
  })

  test('teste falho ou expirado com parecer favorável: aceite bloqueado, sem botão de confirmar', () => {
    for (const [status, title] of [['failed', 'Teste falhou · aceite bloqueado'], ['timed_out', 'Teste excedeu o tempo · aceite bloqueado'], ['cancelled', 'Teste interrompido · aceite bloqueado']] as const) {
      const v = taskView(task({ state: 'vetoed', check: check(status), config: { command: 'npm test', timeoutSec: 600, maxRounds: 3 } }), { hasCheck: true, canAutoCheck: true })
      assert.deepEqual([v.title, v.tone, v.canConfirm, v.check], [title, 'bad', false, null], status)
    }
  })

  test('teste passou: "Teste passou nesta rodada", nunca "Verificado" (E1)', () => {
    const v = taskView(task({ state: 'test_passed', check: check('passed') }), local)
    assert.equal(v.title, 'Teste passou nesta rodada')
    assert.notEqual(v.tone, 'ok')
    assert.equal(v.facts.find((f) => f.label === 'Teste')?.tone, 'ok')
    assert.equal(v.check, null)
  })

  test('parecer inválido: pendência com o motivo; a pessoa decide', () => {
    const v = taskView(task({ state: 'pending', reason: 'review_malformed', review: { status: 'invalid', problem: 'malformed', findings: [], evidence: [], criteria: [], revision: 2, by: 'Claude', at: 0 } }), local)
    assert.equal(v.title, 'Pendente')
    assert.equal(v.lead, 'o parecer não é um JSON válido')
    assert.equal(v.facts.find((f) => f.label === 'Revisão')?.value, 'parecer inválido: o parecer não é um JSON válido')
    assert.equal(v.canConfirm, true)
  })

  test('relato da implementadora aparece como relato, nunca como resultado do teste', () => {
    const v = taskView(task({ writerReport: { changes: ['soma corrigida'], tests: ['npm test passou'], pending: [] } }), local)
    const report = v.facts.find((f) => f.origin === 'writer')!
    assert.equal(report.value, 'não é prova; confira na alteração')
    assert.match(report.detail!, /teste citado: npm test passou/)
    assert.equal(v.facts.find((f) => f.label === 'Teste')?.value, 'Teste não configurado')
  })

  test('SSH ou fora do Windows: sem botão de rodar ou configurar o teste; confirmar continua', () => {
    const v = taskView(task(), { hasCheck: true, canAutoCheck: false })
    assert.deepEqual([v.check, v.canConfirm], [null, true])
  })

  test('pergunta de leitura: respondido, sem fluxo de aceite', () => {
    const v = taskView(task({ state: 'answered', change: 'no', delivered: false }), local)
    assert.deepEqual([v.title, v.canConfirm, v.check], ['Respondido · sem alteração de código', false, null])
    assert.equal(v.facts.some((f) => f.label === 'Teste'), false)
  })

  test('interrompida antes da entrega: sem alteração nem teste inventados, sem confirmar', () => {
    const v = taskView(task({ state: 'interrupted', revision: 0, delivered: false, change: undefined, diffStat: undefined, review: undefined }), local)
    assert.equal(v.title, 'Interrompida')
    assert.deepEqual(v.facts.map((f) => f.label), ['Papéis', 'Pasta'], 'só papéis e pasta: nada observado')
    assert.deepEqual([v.canConfirm, v.check], [false, null])
    // Entregue, com comando configurado, mas sem registro do teste (o app fechou durante o teste): diz que não há resultado.
    const mid = taskView(task({ state: 'interrupted', config: { command: 'npm test', timeoutSec: 60, maxRounds: 2 } }), local)
    assert.equal(mid.facts.find((f) => f.label === 'Teste')?.value, 'sem resultado do teste nesta rodada')
  })

  test('em inglês', () => {
    setLang('en')
    assert.equal(taskHeadline(task()).title, 'Change delivered · awaiting review')
    assert.equal(taskHeadline(confirmTask(task(), 2, 1).task).title, 'Confirmed by you')
    assert.equal(taskHeadline(task({ state: 'vetoed', check: check('timed_out') })).title, 'Test timed out · acceptance blocked')
    assert.equal(taskReasonText('check_script_changed'), 'the test did not run: the test script changed since you confirmed it')
    assert.equal(taskReasonText('review_unknown_decision'), 'the review has an unknown decision')
    assert.equal(taskReasonText('attribution_overlap'), 'the task touched files that already had changes before it; check which change is which')
    assert.equal(taskView(task({ candidate: cand() }), local).facts.find((f) => f.label === 'Change')?.value, '1 file(s) changed by the task')
  })
})

const cand = (over: Partial<CandidateSummary> = {}): CandidateSummary => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.js', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1aaaaaaaaaaaaaaaa', at: 0, ...over
})

describe('taskView com candidato (E2)', () => {
  test('alteração pelo candidato: arquivos da tarefa, commits, preexistência e o conteúdo conferido', () => {
    const c = cand({ files: [{ path: 'soma.js', status: 'modified', sha: 's1' }, { path: 'img.png', status: 'added', sha: 's2', binary: true }, { path: 'b.js', status: 'renamed', from: 'a.js', sha: 's3' }],
      commits: 2, preexisting: 3, headMoved: true })
    const f = taskView(task({ candidate: c }), local).facts.find((x) => x.label === 'Alteração')!
    assert.equal(f.value, '3 arquivo(s) alterado(s) pela tarefa')
    assert.equal(f.tone, undefined)
    assert.equal(f.detail, ['M soma.js', 'A img.png (binário)', 'R a.js → b.js', 'inclui 2 commit(s) feitos durante a tarefa',
      '3 arquivo(s) já alterados antes da tarefa ficaram de fora', 'conteúdo conferido: d1aaaaaaaaaa'].join('\n'))
  })

  test('sobreposição, concorrência, lista incompleta e pasta ilegível aparecem como alerta', () => {
    const over = taskView(task({ state: 'pending', reason: 'attribution_overlap', candidate: cand({ attribution: 'overlap', files: [{ path: 'x.js', status: 'modified', sha: 's', overlap: true }] }) }), local)
    assert.equal(over.lead, 'a tarefa mexeu em arquivos que já tinham mudanças antes dela; confira o que é de cada uma')
    assert.match(over.facts.find((x) => x.label === 'Alteração')!.detail!, /já tinham mudanças antes da tarefa: x\.js/)
    assert.equal(over.canConfirm, true)
    assert.equal(taskView(task({ candidate: cand({ attribution: 'concurrent' }) }), local).facts.find((x) => x.label === 'Alteração')!.tone, 'warn')
    assert.match(taskView(task({ candidate: cand({ complete: false, attribution: 'none', detail: 'mais de 1000 arquivos' }) }), local).facts.find((x) => x.label === 'Alteração')!.detail!, /lista incompleta: mais de 1000 arquivos/)
    assert.equal(taskView(task({ change: 'unknown', candidate: cand({ ok: false, files: [], digest: '' }) }), local).facts.find((x) => x.label === 'Alteração')!.value, 'não deu para ler a pasta')
  })

  test('lista guardada encurtada: diz quantos faltam', () => {
    const f = taskView(task({ candidate: cand({ fileCount: 250 }) }), local).facts.find((x) => x.label === 'Alteração')!
    assert.equal(f.value, '250 arquivo(s) alterado(s) pela tarefa')
    assert.match(f.detail!, /… e mais 249/)
  })

  test('pasta mudou depois da entrega: parecer e teste marcados como de versão anterior', () => {
    const v = taskView(task({ state: 'pending', reason: 'candidate_changed', candidate: cand({ digest: 'd2' }), check: check('passed', { candidate: 'd1' }),
      review: { ...accept(), revision: 2, by: 'Claude', at: 0, candidate: 'd1' } }), local)
    assert.equal(v.lead, 'a pasta mudou depois da entrega; o parecer e o teste são de uma versão anterior')
    assert.deepEqual([v.facts.find((f) => f.label === 'Teste')!.value, v.facts.find((f) => f.label === 'Teste')!.tone], ['Teste passou · npm test (versão anterior)', 'warn'])
    assert.equal(v.facts.find((f) => f.label === 'Revisão')!.value, 'aceitou (versão anterior)')
    assert.equal(v.canConfirm, true)
    // O teste da versão anterior não vale para a atual: oferece rodar de novo (verificação independente).
    assert.equal(taskView(task({ state: 'pending', reason: 'candidate_changed', candidate: cand({ digest: 'd2' }), check: check('passed', { candidate: 'd1' }) }), { hasCheck: true, canAutoCheck: true }).check, 'run')
    assert.equal(taskView(task({ state: 'test_passed', candidate: cand({ digest: 'd1' }), check: check('passed', { candidate: 'd1' }) }), { hasCheck: true, canAutoCheck: true }).check, null)
  })

  test('confirmada e depois a pasta mudou: obsoleta, só histórico', () => {
    const done = { ...confirmTask(task({ candidate: cand() }), 2, 5, 'd1aaaaaaaaaaaaaaaa').task, stale: { at: 9 } }
    const v = taskView(done, local)
    assert.deepEqual([v.title, v.tone, v.canConfirm], ['Confirmado por você · a pasta mudou depois', 'warn', false])
    assert.equal(v.facts.find((f) => f.label === 'Conferência')!.value, 'confirmada na rodada 2 · a pasta mudou depois')
  })

  test('teste sem conclusão porque a pasta mudou durante ele', () => {
    const v = taskView(task({ state: 'pending', reason: 'check_candidate_changed', check: check('unknown', { reason: 'candidate_changed', detail: 'a pasta mudou durante o teste' }) }), local)
    assert.equal(v.lead, 'o teste não vale para a versão entregue: a pasta mudou antes ou durante o teste')
    assert.equal(v.facts.find((f) => f.label === 'Teste')!.value, 'Teste sem conclusão: a pasta mudou durante o teste · npm test')
  })
})

describe('Atividade', () => {
  test('o cartão da tarefa vira um evento com o estado atual; sem registro, diz isso', () => {
    const pane = (messages: any[]) => ({ agentId: 'a', messages })
    const conv: any = { panes: [pane([{ id: 'm1', from: 'app', ts: 1, parts: [{ k: 'task', taskId: 't1' }] }, { id: 'm2', from: 'app', ts: 2, parts: [{ k: 'task', taskId: 'sumiu' }] }]), pane([])],
      tasks: [task({ state: 'vetoed', check: check('failed') })] }
    const ev = activityFeed(conv, []).filter((e) => e.type === 'event') as any[]
    assert.deepEqual(ev.map((e) => [e.title, e.ok]), [['Tarefa · Teste falhou · aceite bloqueado', false], ['Tarefa sem registro', undefined]])
  })
})

describe('vista da tarefa (E5 · T21): papel, base, rodada, próxima ação e ação sobre achado', () => {
  const ro = { ok: true as const, mode: 'dontAsk' }
  const revise = (over: Partial<ParsedReview> = {}) => ({ ...accept({ protocol: 'v1', decision: 'revise', findings: ['c1 · diff-r2: tratar negativos'], ...over }), revision: 2, by: 'Claude', at: 0 })

  test('papéis e base: quem implementa, quem confere e de onde a tarefa partiu', () => {
    const base = { v: 1 as const, ok: true, head: '0123456789ab', branch: 'main', dirty: [{ path: 'a.ts', sha: 'x' }], complete: true, at: 0 }
    const v = taskView(task({ base }), local)
    assert.deepEqual(v.facts.slice(0, 3).map((f) => [f.label, f.value]), [['Papéis', 'Codex implementa · Claude revisa'], ['Pasta', 'C:/proj'], ['Base', 'main @ 0123456']])
    assert.match(v.facts[2].detail!, /1 arquivo\(s\) já alterados antes da tarefa/)
    assert.equal(taskView(task({ mode: 'solo', review: undefined }), local).facts[0].value, 'Codex implementa · você confere')
    assert.equal(taskView(task({ noReviewer: 'no_read_only_mode', review: undefined }), local).facts[0].value, 'Codex implementa · você confere (sem revisão automática)')
  })

  test('tarefa solo entregue: próxima ação lista o que o cartão oferece, na ordem dos botões', () => {
    const solo = task({ mode: 'solo', review: undefined, state: 'test_passed', config: { command: 'npm test', timeoutSec: 600, maxRounds: 3 }, check: check('passed') })
    const v = taskView(solo, { ...local, hasCheck: true, reviewer: ro })
    assert.deepEqual([v.opinion, v.canConfirm, v.findings], [true, true, []])
    assert.equal(v.next, 'Próximo passo: pedir uma segunda opinião ou conferir a alteração e confirmar.')
    assert.equal(taskView(solo, { ...local, reviewer: { ok: false, reason: 'no_read_only_mode' } }).opinion, false, 'sem modo só leitura, sem segunda opinião')
    assert.equal(taskView({ ...solo, review: { ...accept(), revision: 2, by: 'Claude', at: 0, requested: true } }, { ...local, reviewer: ro }).opinion, false, 'uma por versão')
  })

  test('segunda opinião pediu correção: achados com a ação, rótulo próprio e rodadas a mais no contador', () => {
    const x = task({ mode: 'solo', state: 'pending', reason: 'review_revise', review: { ...revise(), requested: true }, extensions: 1 })
    const v = taskView(x, { ...local, reviewer: ro })
    assert.deepEqual(v.findings, ['c1 · diff-r2: tratar negativos'])
    assert.equal(v.facts.find((f) => f.origin === 'reviewer')?.label, 'Segunda opinião')
    assert.equal(v.lead, 'a segunda opinião pediu correção; veja os achados')
    assert.match(v.next!, /^Próximo passo: pedir a correção dos achados, configurar o teste ou conferir a alteração e confirmar\.$/)
    assert.deepEqual(v.round, { n: 2, max: 4 })
  })

  test('teste vetou nas últimas rodadas: a falha do teste é um achado; confirmar não aparece', () => {
    const x = task({ state: 'vetoed', reason: 'round_limit', review: revise(), check: check('failed', { output: 'FAIL soma' }) })
    const v = taskView(x, { ...local, reviewer: ro })
    assert.equal(v.canConfirm, false)
    assert.equal(v.findings.length, 2)
    assert.match(v.findings[1], /falhou \(código 1\)/)
    assert.equal(v.next, 'Próximo passo: pedir a correção dos achados.')
  })

  test('parecer de outra versão da pasta não vira achado', () => {
    const cand = { v: 1, ok: true, complete: true, attribution: 'ok', files: [], preexisting: 0, head: 'h', headMoved: false, indexChanged: false, digest: 'novo', at: 0 } as CandidateSummary
    const x = task({ state: 'pending', reason: 'candidate_changed', candidate: cand, review: { ...revise(), candidate: 'antigo' } })
    assert.deepEqual(taskView(x, { ...local, reviewer: ro }).findings, [])
  })

  test('tela recarregada: pendente com a última revisão; em inglês, os mesmos fatos traduzidos', () => {
    const x = task({ state: 'pending', reason: 'controller_lost', review: undefined, mode: 'solo' })
    assert.match(taskView(x, local).lead!, /nada foi reenviado/)
    setLang('en')
    const v = taskView({ ...x, state: 'test_passed', reason: undefined, check: check('passed') }, { ...local, hasCheck: true, reviewer: ro })
    assert.equal(v.facts[0].value, 'Codex implements · you review')
    assert.equal(v.next, 'Next step: ask for a second opinion or review the change and confirm.')
    assert.equal(taskReasonText('controller_lost'), 'the window reloaded during the task; nothing was sent again and this is the last known revision')
  })
})
