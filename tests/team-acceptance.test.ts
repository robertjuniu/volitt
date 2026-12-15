// Regressões da falsa aprovação no Modo Equipe (P1/P2 do relatório de pesquisa) e matriz de aceite da primeira entrega.
// Revisora com texto livre, bloco quebrado, dois blocos ou enum por prefixo nunca concluem a tarefa; teste falho ou
// expirado veta o aceite; sem teste, a alteração fica aguardando conferência humana.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import type { AppState } from '../src/renderer/src/state.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'
import { diffFromGit } from '../src/main/gitdiff.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
type Pending = { req: any; done: (text: string) => void; stop: () => void }
let pend: Pending[] = []
/** Resultado do teste do projeto (executor real simulado): código, tempo esgotado e saída. */
let check: { code: number | null; timedOut?: boolean; stdout?: string } = { code: 0 }
/** Arquivos alterados que o git informa na pasta da implementadora. */
let diffStat = ' soma.ts | 2 +-\n 1 file changed\n'

beforeEach(() => {
  resetApi(); pend = []; check = { code: 0 }; diffStat = ' soma.ts | 2 +-\n 1 file changed\n'
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }), stop: () => res({ ok: false, text: '', stopped: true }) })) as any)
  // Diff sem candidato: a mesma leitura do processo principal, com o git simulado (stat de diffStat, nada mais).
  respond('gitDiff', () => diffFromGit(async (args) => ({ code: 0, stdout: args.includes('--stat') ? diffStat : '' })))
  respond('checkRun', ((req: any) => Promise.resolve({ status: check.timedOut ? 'timed_out' : check.code === 0 ? 'passed' : 'failed',
    exitCode: check.code, timedOut: !!check.timedOut, durationMs: 1, output: check.stdout ?? '', command: 'npm test', cwd: req.cwd, timeoutSec: 600 })) as any)
})

const HANDOFF = '```handoff\n{"objetivo":"x","instrucoes":["fazer x"],"criterios":["x feito"]}\n```'
const LEGACY = (d: string, extra = '') => '```review\n{"decisao":"' + d + '","correcoes":[' + extra + '],"evidencias":["ok"]}\n```'
const team = (profile: any = {}) =>
  makeState({ profiles: [makeProfile({ checkAuthId: profile.testCommand ? 'auth1' : undefined, ...profile })], conversations: [makeConv({ profileId: 'p1', target: 'team' })] })

/** Coordena, implementa e devolve a revisão; espera o ciclo andar entre os passos. */
async function oneRound(state: AppState, review: string) {
  const m = mountEngine(state)
  m.engine.runTeam('c1', 'objetivo')
  await tick(); pend.shift()!.done(HANDOFF)
  await tick(); pend.shift()!.done('feito')
  await tick(30); pend.shift()!.done(review)
  await tick(30)
  return m
}
const summaries = (s: AppState) => s.conversations[0].panes.flatMap((p) => p.messages.flatMap((m) => m.parts.filter((x) => x.k === 'summary')))
const taskOf = (s: AppState) => (s.conversations[0] as any).tasks?.at(-1)

describe('P1: parecer fora do contrato nunca conclui', () => {
  const cases: [string, string][] = [
    ['texto livre sem bloco ("Please revise the result.")', 'Please revise the result.'],
    ['bloco com JSON quebrado', '```review\n{decisao: aprovado}\n```'],
    ['dois blocos concorrentes', LEGACY('corrigir', '"a"') + '\n\n' + LEGACY('aprovado')],
    ['enum por prefixo ("approved pending verification")', LEGACY('approved pending verification')],
    ['decisão desconhecida ("ok")', LEGACY('ok')],
    ['campos com tipo errado', '```review\n{"decisao":["aprovado"],"correcoes":"nada"}\n```'],
    ['bloco sem fechamento', '```review\n{"decisao":"aprovado"}']
  ]
  for (const [name, review] of cases) {
    test(name, async () => {
      const { state } = await oneRound(team(), review)
      assert.equal(summaries(state()).length, 0, 'sem cartão de conclusão automática')
      assert.equal(pend.length, 0, 'não gasta outra chamada repetindo o parecer')
      const tk = taskOf(state())
      assert.equal(tk?.state, 'pending')
      assert.equal(tk?.review?.status, 'invalid')
      assert.ok(tk?.reason, 'motivo registrado')
    })
  }

  test('com o teste passando, o enum por prefixo também fica pendente (P2 com teste simulado)', async () => {
    const { state } = await oneRound(team({ testCommand: 'npm test' }), LEGACY('approved pending verification'))
    assert.equal(summaries(state()).length, 0)
    assert.equal(taskOf(state())?.state, 'pending')
    assert.equal(taskOf(state())?.check?.status, 'passed')
  })
})

describe('P2: teste obrigatório veta o aceite', () => {
  for (const [name, c, status] of [['falho', { code: 1, stdout: 'FAIL soma' }, 'failed'], ['expirado', { code: null, timedOut: true }, 'timed_out']] as const) {
    test(`parecer favorável com teste ${name}: sem conclusão, falha encaminhada à mesma escritora`, async () => {
      check = c
      const { state } = await oneRound(team({ testCommand: 'npm test', maxRounds: 2 }), LEGACY('aprovado'))
      assert.equal(summaries(state()).length, 0)
      assert.equal(pend.length, 1, 'nova rodada com a mesma implementadora')
      assert.equal(pend[0].req.paneKey, 'c1:1')
      assert.match(pend[0].req.prompt, /npm test/)
      assert.equal(taskOf(state())?.rounds?.[0]?.check?.status, status)
    })

    test(`teste ${name} até o fim do orçamento: aceite bloqueado, sem botão de confirmação`, async () => {
      check = c
      const { state } = await oneRound(team({ testCommand: 'npm test', maxRounds: 1 }), LEGACY('aprovado'))
      assert.equal(pend.length, 0)
      const tk = taskOf(state())
      assert.deepEqual([tk?.state, tk?.reason], ['vetoed', 'round_limit'])
      assert.equal(tk?.check?.status, status)
      assert.equal(summaries(state()).length, 0)
    })
  }
})

describe('Sem teste configurado', () => {
  test('"approved" (inglês, legado) com alteração: entregue e aguardando conferência, sem marca de concluído', async () => {
    const { state } = await oneRound(team(), LEGACY('approved'))
    assert.equal(pend.length, 0)
    const tk = taskOf(state())
    assert.equal(tk?.state, 'delivered')
    assert.equal(tk?.review?.decision, 'accept')
    assert.equal(tk?.review?.protocol, 'legacy')
    assert.equal(tk?.check?.status, 'not_configured')
    assert.equal(summaries(state()).length, 0)
  })
})

describe('Teste passou', () => {
  test('parecer favorável e teste com saída zero: mostra o sucesso, sem "Verificado" antes da atribuição (E2)', async () => {
    const { state } = await oneRound(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    const tk = taskOf(state())
    assert.equal(tk?.state, 'test_passed')
    assert.equal(tk?.check?.status, 'passed')
    assert.equal(tk?.check?.revision, tk?.revision)
    assert.equal(tk?.check?.origin, 'host')
    assert.equal(callsTo('checkRun').length, 1)
  })
})

describe('Pergunta de leitura', () => {
  test('sem alteração na pasta e sem ferramentas de escrita: responde sem fluxo de aceite de código', async () => {
    diffStat = ''
    const { state } = await oneRound(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    assert.equal(taskOf(state())?.state, 'answered')
    assert.equal(callsTo('checkRun').length, 0, 'não roda o teste para uma explicação')
  })
})

describe('Reserva de início (T15)', () => {
  test('dois inícios com a mesma intenção, antes do primeiro await: um ciclo só, e o segundo devolve o estado corrente', async () => {
    const { engine } = mountEngine(team())
    const a = engine.runTeam('c1', 'objetivo')
    const b = await engine.runTeam('c1', 'objetivo')
    await tick()
    assert.equal(b.status, 'running')
    assert.equal(pend.length, 1, 'só uma coordenação despachada')
    pend.shift()!.done(HANDOFF); await tick(); pend.shift()!.done('feito'); await tick(30); pend.shift()!.done(LEGACY('aprovado')); await tick(30)
    assert.equal((await a).taskId, b.taskId)
  })

  test('objetivo diferente durante a execução entra na fila da coordenadora, sem abrir outro ciclo', async () => {
    const { engine } = mountEngine(team())
    engine.runTeam('c1', 'objetivo')
    assert.equal((await engine.runTeam('c1', 'outro objetivo')).status, 'queued')
    await tick()
    assert.equal(pend.length, 1)
    // POST-003: o plano espera a decisão de leitura do main; o objetivo na fila vai junto da próxima etapa da
    // coordenadora (o próprio plano), sem abrir outro ciclo.
    assert.equal(callsTo('run').length, 1)
    assert.match(pend[0].req.prompt, /Mensagens que o usuário mandou enquanto você trabalhava:\n- outro objetivo/)
  })
})

describe('Confirmar manualmente', () => {
  test('clique duplicado grava uma única confirmação, com origem humana e a revisão mostrada', async () => {
    const { engine, state } = await oneRound(team(), LEGACY('aprovado'))
    const tk = taskOf(state())
    engine.confirm('c1', tk.id, tk.revision)
    const first = taskOf(state()).confirmation
    engine.confirm('c1', tk.id, tk.revision)
    assert.equal(taskOf(state()).state, 'confirmed')
    assert.deepEqual(taskOf(state()).confirmation, first)
    assert.deepEqual([first.by, first.revision, first.from], ['human', 1, 'delivered'])
    assert.equal(taskOf(state()).check.status, 'not_configured', 'a confirmação não registra teste como passado')
  })

  test('clique vindo de cartão de outra revisão não confirma', async () => {
    const { engine, state } = await oneRound(team(), LEGACY('aprovado'))
    engine.confirm('c1', taskOf(state()).id, 7)
    assert.equal(taskOf(state()).state, 'delivered')
  })

  test('teste falho: o botão de confirmação não suprime o veto', async () => {
    check = { code: 1 }
    const { engine, state } = await oneRound(team({ testCommand: 'npm test', maxRounds: 1 }), LEGACY('aprovado'))
    engine.confirm('c1', taskOf(state()).id, 1)
    assert.equal(taskOf(state()).state, 'vetoed')
    assert.equal(taskOf(state()).confirmation, undefined)
  })

  test('uma tarefa nova na conversa torna a anterior só histórico: o cartão antigo não confirma mais', async () => {
    const { engine, state } = await oneRound(team(), LEGACY('aprovado'))
    const old = taskOf(state())
    engine.runTeam('c1', 'segundo objetivo'); await tick()
    const prev = state().conversations[0].tasks!.find((x) => x.id === old.id)!
    assert.equal(prev.state, 'superseded')
    engine.confirm('c1', old.id, old.revision)
    assert.equal(state().conversations[0].tasks!.find((x) => x.id === old.id)!.confirmation, undefined)
  })
})

describe('Cancelamento e resposta tardia', () => {
  test('Parar com a escritora trabalhando: a resposta que chega depois não reabre despacho nem vira entrega', async () => {
    const { engine, state } = mountEngine(team({ testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick()
    engine.stop('c1')
    pend.shift()!.done('feito mesmo assim')   // o CLI devolve ok depois do Parar
    await tick(40)
    assert.equal(pend.length, 0)
    assert.equal(callsTo('checkRun').length, 0)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.delivered, tk.review], ['cancelled', false, undefined])
  })
})

describe('Correção e nova revisão', () => {
  test('correção válida volta à mesma escritora; a nova revisão invalida parecer e teste anteriores', async () => {
    const m = mountEngine(team({ testCommand: 'npm test' }))
    m.engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30); pend.shift()!.done(LEGACY('corrigir', '"tratar zero"'))
    await tick(30)
    assert.equal(pend[0].req.paneKey, 'c1:1')
    assert.match(pend[0].req.prompt, /tratar zero/)
    const tk = taskOf(m.state())
    assert.deepEqual([tk.revision, tk.check, tk.review], [2, undefined, undefined])
    assert.deepEqual([tk.rounds[0].revision, tk.rounds[0].check.status, tk.rounds[0].review.decision], [1, 'passed', 'revise'])
  })

  test('mesmo pedido, mesma falha e mesma informação da rodada anterior: para antes de gastar o saldo', async () => {
    const m = mountEngine(team({ maxRounds: 5 }))
    m.engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    for (let r = 0; r < 2; r++) {
      await tick(); pend.shift()!.done('feito')
      await tick(30); pend.shift()!.done(LEGACY('corrigir', '"tratar zero"'))
      await tick(30)
    }
    assert.equal(pend.length, 0, 'não abriu a terceira rodada')
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['pending', 'no_new_information'])
  })
})

describe('Configuração congelada e perfil legado', () => {
  test('editar o perfil durante a execução vale para a próxima: o teste roda com a autorização fixada no início', async () => {
    const m = mountEngine(team({ testCommand: 'npm test' }))
    m.engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    const st = m.state()
    // Como o App: o usuário salvou o projeto com outro comando enquanto a escritora trabalhava.
    const edited = { ...st, profiles: [{ ...st.profiles[0], testCommand: 'npm run lint', checkAuthId: 'auth2' }] }
    Object.assign(st, edited)
    await tick(); pend.shift()!.done('feito'); await tick(30)
    assert.equal(callsTo('checkRun')[0][0].authId, 'auth1')
    assert.equal(taskOf(m.state()).config.command, 'npm test')
  })

  test('perfil antigo fora da faixa: nada é despachado e a mensagem diz o ajuste', async () => {
    const { engine, state } = mountEngine(team({ testCommand: 'npm test', testTimeoutSec: 7200, maxRounds: 9 }))
    engine.runTeam('c1', 'objetivo'); await tick(20)
    assert.equal(pend.length, 0)
    const text = state().conversations[0].panes[0].messages.at(-1)!.parts.map((p: any) => p.text).join('')
    assert.match(text, /3\.600 segundos \(salvo: 7200\)/)
    assert.match(text, /1 e 5 \(salvo: 9\)/)
    assert.equal(state().profiles[0].maxRounds, 9, 'o valor salvo fica como estava')
  })

  test('perfil antigo sem os campos novos usa 600 s e 3 rodadas', async () => {
    const s = team()
    delete (s.profiles[0] as any).testTimeoutSec; delete (s.profiles[0] as any).maxRounds
    const { state } = await oneRound(s, LEGACY('aprovado'))
    assert.deepEqual([taskOf(state()).config.timeoutSec, taskOf(state()).config.maxRounds], [600, 3])
  })

  test('teste configurado sem autorização no processo principal: não roda e fica para a decisão humana', async () => {
    const s = team({ testCommand: 'npm test' }); delete s.profiles[0].checkAuthId
    const { state } = await oneRound(s, LEGACY('aprovado'))
    assert.equal(callsTo('checkRun').length, 0)
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'check_not_authorized'])
  })

  test('script alterado pela tarefa (o processo principal recusa rodar): pendente, sem veto', async () => {
    respond('checkRun', () => Promise.resolve({ status: 'not_run' as const, reason: 'script_changed' as const }))
    const { state } = await oneRound(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'check_script_changed'])
  })

  test('conversa por SSH: sem revisão automática (matriz) e sem o teste automático; a pessoa confere', async () => {
    const s = team({ testCommand: 'npm test' })
    s.connections = [...s.connections, { id: 'vps', name: 'VPS', kind: 'ssh' }]
    s.conversations[0] = { ...s.conversations[0], connectionId: 'vps' }
    const { engine, state } = mountEngine(s)
    engine.runTeam('c1', 'objetivo')
    await tick()
    assert.deepEqual(pend.map((p) => p.req.paneKey), ['c1:1'], 'a coordenadora não planeja por SSH')
    pend.shift()!.done('feito')
    await tick(30)
    assert.equal(pend.length, 0, 'nenhuma revisão automática por SSH')
    assert.equal(callsTo('checkRun').length, 0)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason, tk.noReviewer, tk.review], ['pending', 'check_unsupported', 'transport_unverified', undefined])
  })
})

describe('Teste depois da entrega', () => {
  test('entregue sem teste → usuário configura e roda: passou mostra o teste; falhou veta', async () => {
    for (const [c, want] of [[{ code: 0 }, 'test_passed'], [{ code: 2 }, 'vetoed']] as const) {
      check = c
      const { engine, state } = await oneRound(team(), LEGACY('aprovado'))
      const st = state()
      Object.assign(st, { profiles: [{ ...st.profiles[0], testCommand: 'npm test', checkAuthId: 'auth9' }] })
      // Revalidação de POST-001: a tarefa começou sem teste; o do projeto só passa a valer por decisão registrada nela.
      assert.equal(engine.adoptCheck('c1', taskOf(st).id), true)
      assert.deepEqual(taskOf(state()).criterionChanges?.map((x: { to: string }) => x.to), ['npm test'])
      await engine.runTaskCheck('c1', taskOf(st).id)
      assert.equal(taskOf(state()).state, want)
      assert.equal(taskOf(state()).check.later, true)
      assert.equal(callsTo('checkRun').at(-1)![0].authId, 'auth9')
    }
  })
})

// ---------- E2: candidato da tarefa (git simulado; a captura real está em tests/candidate.test.ts) ----------

const SNAP = { v: 1 as const, ok: true, root: 'C:/p', head: 'h0', base: 'h0', dirty: [], complete: true, at: 1 }
/** Candidato que o processo principal devolve depois da escritora (mutável entre os passos). */
let cand: any
const mkCand = (over: Record<string, unknown> = {}) => ({
  v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'soma.ts', status: 'modified', sha: 's1' }], preexisting: 0, head: 'h0',
  headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M soma.ts', diff: 'diff --git a/soma.ts b/soma.ts\n-  return a - b\n+  return a + b',
  diffTruncated: false, ...over
})
/** O teste preso ao candidato: o processo principal devolve o digest conferido antes e depois (ou o desvio). */
let bound: (req: any) => Record<string, unknown>

/** Uma rodada guardando o prompt que a revisora recebeu. */
async function e2Round(state: AppState, review: string) {
  const m = mountEngine(state)
  m.engine.runTeam('c1', 'objetivo')
  await tick(); pend.shift()!.done(HANDOFF)
  await tick(); pend.shift()!.done('feito')
  await tick(30)
  const reviewPrompt: string = pend[0]?.req.prompt ?? ''
  pend.shift()?.done(review)
  await tick(30)
  return { ...m, reviewPrompt }
}

describe('E2: candidato da tarefa', () => {
  beforeEach(() => {
    cand = mkCand()
    bound = (req) => ({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
    respond('gitCandidate', () => Promise.resolve(cand))
    respond('checkRun', ((req: any) => Promise.resolve(bound(req))) as any)
  })

  test('foto antes do despacho; teste preso ao digest; revisora recebe o candidato, não o diff contra o HEAD', async () => {
    diffStat = ''
    const { state, reviewPrompt } = await e2Round(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    const tk = taskOf(state())
    assert.deepEqual(callsTo('gitSnapshot').length, 1)
    assert.deepEqual(tk.base, SNAP)
    const run = callsTo('checkRun')[0][0]
    assert.deepEqual([run.expect, run.base], ['d1', SNAP])
    assert.deepEqual([tk.candidate.digest, tk.check.candidate, tk.review.candidate, tk.rounds[0].candidate], ['d1', 'd1', 'd1', 'd1'])
    assert.equal(tk.candidate.diff, undefined, 'o texto do diff não fica salvo na tarefa')
    assert.match(reviewPrompt, /Alterações desta tarefa desde o início/)
    assert.match(reviewPrompt, /\+  return a \+ b/)
    assert.equal(callsTo('gitDiff').length, 0, 'o diff da E1 não roda com candidato')
    // Critério do plano sem verificador: o teste passou, falta a conferência (nada de "Verificado").
    assert.equal(tk.state, 'test_passed')
  })

  test('commit feito durante a tarefa entra no candidato (o diff contra o HEAD novo viria vazio)', async () => {
    diffStat = ''
    cand = mkCand({ headMoved: true, commits: 1, head: 'h1' })
    const { state, reviewPrompt } = await e2Round(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    assert.equal(taskOf(state()).change, 'yes')
    assert.equal(callsTo('checkRun').length, 1)
    assert.match(reviewPrompt, /Inclui 1 commit\(s\) feitos durante a tarefa/)
  })

  const blocked: [string, Record<string, unknown>, string][] = [
    ['sobreposição com mudança anterior', { attribution: 'overlap', files: [{ path: 'soma.ts', status: 'modified', sha: 's1', overlap: true }] }, 'attribution_overlap'],
    ['HEAD fora da linha da base', { attribution: 'concurrent', headMoved: true }, 'concurrent_change'],
    ['lista incompleta', { complete: false, attribution: 'none', detail: 'mais de 1000 arquivos' }, 'diff_incomplete']
  ]
  for (const [name, over, reason] of blocked) {
    test(`${name}: pendente (${reason}) mesmo com o teste passando; a pessoa decide`, async () => {
      cand = mkCand(over)
      const { state, reviewPrompt } = await e2Round(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
      const tk = taskOf(state())
      assert.deepEqual([tk.state, tk.reason, tk.check.status], ['pending', reason, 'passed'])
      assert.match(reviewPrompt, /Atenção:/)
      const { canConfirm } = await import('../src/shared/acceptance.ts')
      assert.equal(canConfirm(tk), true)
    })
  }

  test('candidato ilegível (sem resposta do processo principal): pendente, diff_incomplete', async () => {
    respond('gitCandidate', () => Promise.resolve(null))
    const { state } = await e2Round(team(), LEGACY('aprovado'))
    const tk = taskOf(state())
    assert.deepEqual([tk.change, tk.state, tk.reason], ['unknown', 'pending', 'diff_incomplete'])
  })

  test('a pasta mudou durante o teste: sem conclusão, pendente com o motivo', async () => {
    bound = (req) => ({ status: 'unknown', reason: 'candidate_changed', detail: 'a pasta mudou durante o teste', command: 'npm test', cwd: req.cwd })
    const { state } = await e2Round(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'check_candidate_changed'])
  })

  test('a mesma falha no mesmo conteúdo: para sem gastar a terceira rodada', async () => {
    bound = (req) => ({ status: 'failed', exitCode: 1, output: 'FAIL soma', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    const m = mountEngine(team({ testCommand: 'npm test', maxRounds: 3 }))
    m.engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    for (let r = 0; r < 2; r++) { await tick(); pend.shift()!.done('feito'); await tick(30); pend.shift()!.done(LEGACY('aprovado')); await tick(30) }
    assert.equal(pend.length, 0)
    assert.deepEqual([taskOf(m.state()).state, taskOf(m.state()).reason], ['vetoed', 'no_new_information'])
  })

  test('Confirmar com a pasta igual grava o digest conferido', async () => {
    const { engine, state } = await e2Round(team(), LEGACY('aprovado'))
    const tk = taskOf(state())
    assert.equal(tk.state, 'delivered')
    assert.equal(await engine.confirm('c1', tk.id, tk.revision), 'confirmed')
    assert.equal(taskOf(state()).confirmation.candidate, 'd1')
  })

  test('pasta mudou depois da entrega: Confirmar não grava; a tarefa passa à versão atual e o segundo clique decide sobre ela', async () => {
    const { engine, state } = await e2Round(team(), LEGACY('aprovado'))
    const tk = taskOf(state())
    cand = mkCand({ digest: 'd2', files: [{ path: 'soma.ts', status: 'modified', sha: 's2' }] })
    assert.equal(await engine.confirm('c1', tk.id, tk.revision), 'changed')
    const now = taskOf(state())
    assert.deepEqual([now.state, now.reason, now.candidate.digest, now.confirmation, now.review.candidate], ['pending', 'candidate_changed', 'd2', undefined, 'd1'])
    assert.equal(await engine.confirm('c1', tk.id, tk.revision), 'confirmed')
    assert.deepEqual([taskOf(state()).confirmation.candidate, taskOf(state()).confirmation.from], ['d2', 'pending'])
  })

  test('ao reabrir: confirmada com a pasta mudada fica obsoleta; pasta igual não muda nada', async () => {
    const { engine, state } = await e2Round(team(), LEGACY('aprovado'))
    const tk = taskOf(state())
    await engine.confirm('c1', tk.id, tk.revision)
    const confirmed = taskOf(state())
    await engine.recheckTask('c1')
    assert.equal(taskOf(state()), confirmed, 'mesma pasta: nada muda')
    cand = mkCand({ digest: 'd3' })
    await engine.recheckTask('c1')
    assert.deepEqual([taskOf(state()).state, !!taskOf(state()).stale], ['confirmed', true])
  })

  test('ao reabrir: tarefa em aberto com a pasta mudada fica pendente; vetada não muda', async () => {
    const { engine, state } = await e2Round(team(), LEGACY('aprovado'))
    cand = mkCand({ digest: 'd4' })
    await engine.recheckTask('c1')
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'candidate_changed'])
    bound = (req) => ({ status: 'failed', exitCode: 1, output: 'x', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    cand = mkCand()
    const v = await e2Round(team({ testCommand: 'npm test', maxRounds: 1 }), LEGACY('aprovado'))
    const vetoed = taskOf(v.state())
    cand = mkCand({ digest: 'd5' })
    await v.engine.recheckTask('c1')
    assert.equal(taskOf(v.state()), vetoed)
  })

  test('teste depois da entrega roda no candidato atual: verificação da versão nova, parecer anterior só no histórico', async () => {
    const { engine, state } = await e2Round(team(), LEGACY('aprovado'))
    const st = state()
    Object.assign(st, { profiles: [{ ...st.profiles[0], testCommand: 'npm test', checkAuthId: 'auth9' }] })
    assert.equal(engine.adoptCheck('c1', taskOf(st).id), true, 'a tarefa começou sem teste: a troca é decisão registrada')
    cand = mkCand({ digest: 'd2' })
    await engine.runTaskCheck('c1', taskOf(st).id)
    assert.equal(callsTo('checkRun').at(-1)![0].expect, 'd2')
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason, tk.check.status, tk.check.candidate, tk.candidate.digest], ['pending', 'candidate_changed', 'passed', 'd2', 'd2'])
  })

  test('pasta sem git (foto recusada): segue o fluxo da E1, sem candidato e sem vínculo', async () => {
    respond('gitSnapshot', () => Promise.resolve({ v: 1, ok: false, error: 'not_git', head: null, dirty: [], complete: false, at: 1 }) as any)
    respond('checkRun', ((req: any) => Promise.resolve({ status: 'passed', exitCode: 0, command: 'npm test', cwd: req.cwd, timeoutSec: 600 })) as any)
    const { state } = await e2Round(team({ testCommand: 'npm test' }), LEGACY('aprovado'))
    const tk = taskOf(state())
    assert.deepEqual([tk.base, tk.candidate, tk.state], [undefined, undefined, 'test_passed'])
    assert.equal(callsTo('gitCandidate').length, 0)
    assert.equal(callsTo('checkRun')[0][0].expect, undefined)
  })
})

describe('Recarga', () => {
  test('tarefa que estava rodando volta como interrompida, com cartão e sem confirmação; histórico antigo fica como está', async () => {
    const { reconcileTasks } = await import('../src/renderer/src/state.ts')
    const { canConfirm } = await import('../src/shared/acceptance.ts')
    const { state } = await oneRound(team(), LEGACY('aprovado'))
    const done = taskOf(state())
    const legacy = { id: 'old', from: 'app' as const, ts: 1, status: 'done' as const, parts: [{ k: 'summary' as const, decision: 'Concluído na rodada 1', items: [] }] }
    const conv = { ...state().conversations[0], tasks: [done, { ...done, id: 't-run', state: 'running' as const }] }
    conv.panes = [{ ...conv.panes[0], messages: [legacy, ...conv.panes[0].messages] }, conv.panes[1]]
    const back = reconcileTasks(conv, 99)
    const t2 = back.tasks!.find((x) => x.id === 't-run')!
    assert.equal(t2.state, 'interrupted')
    assert.equal(canConfirm(t2), false)
    assert.deepEqual(back.panes[0].messages.at(-1)!.parts, [{ k: 'task', taskId: 't-run' }])
    assert.deepEqual(back.panes[0].messages[0], legacy)
    assert.equal(back.tasks!.find((x) => x.id === done.id)!.state, 'delivered')
    assert.equal(reconcileTasks(back), back, 'nada para reconciliar: mesma conversa')
  })
})

// ---------- E3 · T13: uma escritora por pasta (matriz de permissões e conferência da pasta na revisão) ----------

describe('E3: revisão restrita ou conferência humana', () => {
  const acp = (profile: any = {}) => {
    const s = team(profile)
    s.conversations[0] = { ...s.conversations[0], panes: [{ ...s.conversations[0].panes[0], agentId: 'agy' }, s.conversations[0].panes[1]] }
    return s
  }

  test('CLI sem modo só leitura (ACP): ninguém revisa sozinho; teste passou e a pessoa confere', async () => {
    const { engine, state } = mountEngine(acp({ testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick()
    assert.deepEqual(pend.map((p) => p.req.paneKey), ['c1:1'])
    pend.shift()!.done('feito')
    await tick(30)
    assert.equal(pend.length, 0, 'nenhuma chamada à coordenadora')
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason, tk.noReviewer, tk.check.status], ['pending', 'reviewer_unrestricted', 'no_read_only_mode', 'passed'])
    assert.equal(summaries(state()).length, 0)
    const { canConfirm } = await import('../src/shared/acceptance.ts')
    assert.equal(canConfirm(tk), true, 'a pessoa pode aceitar depois de conferir')
    const { taskView } = await import('../src/renderer/src/task-view.ts')
    const v = taskView(tk, { hasCheck: true, canAutoCheck: true })
    assert.equal(v.title, 'Pendente')
    assert.ok(v.facts.some((f: any) => f.label === 'Revisão' && /sem revisora automática/.test(f.value)))
  })

  test('sem revisora, o teste que falha ainda volta para a escritora; depois de passar, a pessoa confere', async () => {
    check = { code: 1, stdout: 'FAIL soma' }
    const { engine, state } = mountEngine(acp({ testCommand: 'npm test' }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    assert.equal(pend.length, 1, 'segunda rodada para a escritora')
    assert.equal(pend[0].req.paneKey, 'c1:1')
    assert.match(pend[0].req.prompt, /FAIL soma/)
    check = { code: 0 }
    pend.shift()!.done('corrigido')
    await tick(30)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason, tk.revision, tk.rounds.length], ['pending', 'reviewer_unrestricted', 2, 2])
  })

  test('sem revisora, teste falhando até o fim das rodadas: vetado, sem aceite', async () => {
    check = { code: 1, stdout: 'FAIL' }
    const { engine, state } = mountEngine(acp({ testCommand: 'npm test', maxRounds: 2 }))
    engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done('feito')
    await tick(30); check = { code: 1, stdout: 'FAIL de novo' }; pend.shift()!.done('tentei')
    await tick(30)
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason], ['vetoed', 'round_limit'])
    const { canConfirm } = await import('../src/shared/acceptance.ts')
    assert.equal(canConfirm(tk), false)
  })

  test('a revisão roda numa sessão nova e não troca a sessão do painel', async () => {
    const s = team()
    const p0 = s.conversations[0].panes[0]
    s.conversations[0] = { ...s.conversations[0], panes: [{ ...p0, sessionId: 'S-plano', sessionKey: 'local|claude|C:/projeto' }, s.conversations[0].panes[1]] }
    const m = mountEngine(s)
    m.engine.runTeam('c1', 'objetivo')
    await tick(); const plan = pend.shift()!; plan.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    const review = pend.shift()!
    assert.equal(plan.req.sessionId, 'S-plano', 'o planejamento continua a sessão da coordenadora')
    assert.equal(review.req.sessionId, undefined, 'a revisão começa do zero')
    assert.equal(review.req.mode, 'dontAsk')
    review.done(LEGACY('aprovado'))
    await tick(30)
    assert.equal(m.state().conversations[0].panes[0].sessionId, 'S-plano')
  })
})

describe('E3: a pasta conferida depois da revisão', () => {
  beforeEach(() => {
    cand = mkCand()
    bound = (req) => ({ status: 'passed', exitCode: 0, durationMs: 1, output: 'ok', command: 'npm test', cwd: req.cwd, timeoutSec: 600, candidate: req.expect })
    respond('gitSnapshot', () => Promise.resolve(SNAP) as any)
    respond('gitCandidate', () => Promise.resolve(cand))
    respond('checkRun', ((req: any) => Promise.resolve(bound(req))) as any)
  })

  /** Uma rodada em que `during` roda enquanto a revisora ainda não respondeu. */
  async function roundWith(review: string, during: () => void) {
    const m = mountEngine(team({ testCommand: 'npm test' }))
    m.engine.runTeam('c1', 'objetivo')
    await tick(); pend.shift()!.done(HANDOFF)
    await tick(); pend.shift()!.done('feito')
    await tick(30)
    during()
    pend.shift()!.done(review)
    await tick(30)
    return m
  }

  test('pasta igual antes e depois do parecer: segue o contrato da E2', async () => {
    const { state } = await roundWith(LEGACY('aprovado'), () => {})
    const tk = taskOf(state())
    assert.equal(tk.state, 'test_passed')
    assert.equal(callsTo('gitCandidate').length, 2, 'lida depois da escritora e de novo depois da revisora')
  })

  test('alguém escreveu durante a revisão: o parecer não vale; pendente com a versão atual, nada verificado', async () => {
    const { state } = await roundWith(LEGACY('aprovado'), () => { cand = mkCand({ digest: 'd2', files: [{ path: 'soma.ts', status: 'modified', sha: 's2' }] }) })
    const tk = taskOf(state())
    assert.deepEqual([tk.state, tk.reason], ['pending', 'changed_during_review'])
    assert.equal(tk.candidate.digest, 'd2', 'o cartão mostra a versão que está na pasta agora')
    assert.equal(tk.review.candidate, 'd1', 'o parecer fica registrado para a versão que a revisora viu')
    assert.equal(summaries(state()).length, 0)
  })

  test('escrita durante um pedido de correção também para o ciclo (as mudanças não entram na conta da escritora)', async () => {
    const { state } = await roundWith(LEGACY('corrigir', '"faltou o caso negativo"'), () => { cand = mkCand({ digest: 'd2' }) })
    assert.equal(pend.length, 0, 'nada volta para a escritora')
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'changed_during_review'])
  })

  test('não deu para ler a pasta depois do parecer: pendente, lista incompleta', async () => {
    const { state } = await roundWith(LEGACY('aprovado'), () => { cand = mkCand({ ok: false, complete: false, attribution: 'none' }) })
    assert.deepEqual([taskOf(state()).state, taskOf(state()).reason], ['pending', 'diff_incomplete'])
  })
})
