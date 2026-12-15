// Uma escritora por pasta (E3 · T13): contrato da matriz de permissões, argumentos que cada CLI recebe no modo de
// leitura, reserva da pasta no processo principal e avaliação sem revisora. Nada aqui chama um CLI de verdade.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildArgs } from '../src/main/adapters.ts'
import { folderKey, WriterLocks } from '../src/main/writers.ts'
import { canConfirm, evaluateRound, evaluateWithoutReview, withLaterCheck, type CheckRecord, type TeamTask } from '../src/shared/acceptance.ts'
import { READ_ONLY_MODE, reviewAccess, writesWorkspace } from '../src/shared/review-access.ts'

describe('matriz de permissões', () => {
  test('revisão sozinha só com CLI de modo só leitura conhecido, conexão local e Windows', () => {
    for (const kind of ['claude', 'codex', 'gemini'] as const)
      assert.deepEqual(reviewAccess({ kind, connection: 'local', platform: 'win32' }), { ok: true, mode: READ_ONLY_MODE[kind] })
    assert.deepEqual(reviewAccess({ kind: 'acp', connection: 'local', platform: 'win32' }), { ok: false, reason: 'no_read_only_mode' })
    assert.deepEqual(reviewAccess({ kind: 'plain', connection: 'local', platform: 'win32' }), { ok: false, reason: 'no_read_only_mode' })
    assert.deepEqual(reviewAccess({ kind: 'claude', connection: 'ssh', platform: 'win32' }), { ok: false, reason: 'transport_unverified' })
    assert.deepEqual(reviewAccess({ kind: 'codex', connection: undefined, platform: 'win32' }), { ok: false, reason: 'transport_unverified' })
    assert.deepEqual(reviewAccess({ kind: 'gemini', connection: 'local', platform: 'darwin' }), { ok: false, reason: 'platform_unverified' })
    assert.deepEqual(reviewAccess({ kind: undefined, connection: 'local', platform: 'win32' }), { ok: false, reason: 'unknown_agent' })
  })

  test('o modo de leitura da matriz chega ao CLI como restrição (argumentos)', () => {
    const args = (kind: 'claude' | 'codex' | 'gemini') => buildArgs(kind, [], { mode: READ_ONLY_MODE[kind] }).join(' ')
    assert.match(args('claude'), /--permission-mode dontAsk/)
    assert.match(args('codex'), /-c sandbox_mode="read-only"/)
    assert.match(args('gemini'), /--approval-mode default/)
  })

  test('só o modo de leitura da matriz conta como leitura; vazio é o padrão do CLI e conta como escrita', () => {
    assert.equal(writesWorkspace('claude', 'dontAsk'), false)
    assert.equal(writesWorkspace('codex', 'read-only'), false)
    assert.equal(writesWorkspace('gemini', 'default'), false)
    for (const [kind, mode] of [['claude', undefined], ['claude', ''], ['claude', 'acceptEdits'], ['claude', 'plan'], ['codex', 'workspace-write'],
      ['gemini', ''], ['gemini', 'yolo'], ['acp', 'read-only'], ['plain', undefined]] as const)
      assert.equal(writesWorkspace(kind, mode), true, `${kind}/${mode}`)
  })
})

describe('reserva da pasta para uma escritora', () => {
  const local = { id: 'local', kind: 'local' as const }
  const win = (p: string) => folderKey(local, p, { platform: 'win32', real: (x) => x })

  test('chave canônica: caixa, barras e barra final não fazem duas pastas no Windows', () => {
    assert.equal(win('C:\\Projeto\\App\\'), win('c:/projeto/app'))
    assert.equal(folderKey({ id: 'vps', kind: 'ssh' }, '/srv/app/'), 'ssh:vps:/srv/app')
    assert.notEqual(folderKey({ id: 'vps', kind: 'ssh' }, '/srv/app'), folderKey({ id: 'outra', kind: 'ssh' }, '/srv/app'))
  })

  test('atalho ou junção para a mesma pasta vira a mesma chave (caminho real)', () => {
    const real = (p: string) => (p.toLowerCase().includes('atalho') ? 'C:\\projeto\\app' : p)
    assert.equal(folderKey(local, 'C:\\atalho', { platform: 'win32', real }), win('C:\\projeto\\app'))
  })

  test('segunda escritora na mesma pasta, numa de dentro ou numa de fora é recusada; outra pasta não', () => {
    const w = new WriterLocks()
    const a = w.acquire(win('C:/projeto/app'), 'c1:0')
    assert.equal(a.ok, true)
    assert.deepEqual(w.acquire(win('C:/Projeto/App'), 'c1:1'), { ok: false, owner: 'c1:0' })
    assert.deepEqual(w.acquire(win('C:/projeto/app/src'), 'c2:0'), { ok: false, owner: 'c1:0' })
    assert.deepEqual(w.acquire(win('C:/projeto'), 'c2:0'), { ok: false, owner: 'c1:0' })
    assert.equal(w.acquire(win('C:/projeto/app-volitt/b'), 'c2:0').ok, true, 'worktree ao lado não é a mesma pasta')
    assert.equal(w.acquire(win('C:/projeto/application'), 'c3:0').ok, true, 'prefixo de nome não é pasta de dentro')
  })

  test('liberar devolve a pasta; liberar duas vezes não solta a reserva de outro', () => {
    const w = new WriterLocks()
    const a = w.acquire(win('C:/p'), 'c1:0')
    assert.ok(a.ok)
    a.release()
    const b = w.acquire(win('C:/p'), 'c1:1')
    assert.ok(b.ok)
    a.release()
    assert.deepEqual(w.acquire(win('C:/p'), 'c2:0'), { ok: false, owner: 'c1:1' })
    b.release()
    assert.deepEqual(w.holders(), [])
  })

  test('o mesmo painel pode reservar de novo (nova tentativa com outro modelo) e precisa liberar as duas', () => {
    const w = new WriterLocks()
    const a = w.acquire(win('C:/p'), 'c1:0'), b = w.acquire(win('C:/p'), 'c1:0')
    assert.ok(a.ok && b.ok)
    a.release()
    assert.equal(w.acquire(win('C:/p'), 'c9:0').ok, false)
    b.release()
    assert.equal(w.acquire(win('C:/p'), 'c9:0').ok, true)
  })
})

describe('avaliação sem revisora e pasta lida depois do parecer', () => {
  const passed: CheckRecord = { status: 'passed', origin: 'host', revision: 1, command: 'npm test', candidate: 'd1', at: 1 }
  const cand = { ok: true, complete: true, attribution: 'ok' as const, digest: 'd1' }

  test('sem revisora: passou ou sem teste fica com a pessoa; falha veta; resposta sem mudança termina', () => {
    assert.deepEqual(evaluateWithoutReview({ check: passed, change: 'yes', roundsLeft: 2, repeated: false, candidate: cand }),
      { next: 'stop', state: 'pending', reason: 'reviewer_unrestricted', corrections: [] })
    assert.equal(evaluateWithoutReview({ check: { status: 'not_configured', origin: 'host', revision: 1, at: 1 }, change: 'yes', roundsLeft: 0, repeated: false }).reason, 'reviewer_unrestricted')
    const failed: CheckRecord = { status: 'failed', origin: 'host', revision: 1, command: 'npm test', exitCode: 1, output: 'FAIL', at: 1 }
    const again = evaluateWithoutReview({ check: failed, change: 'yes', roundsLeft: 1, repeated: false })
    assert.equal(again.next, 'continue')
    assert.match(again.corrections[0], /FAIL/)
    assert.deepEqual(evaluateWithoutReview({ check: failed, change: 'yes', roundsLeft: 0, repeated: false }).state, 'vetoed')
    assert.equal(evaluateWithoutReview({ check: passed, change: 'no', roundsLeft: 0, repeated: false }).state, 'answered')
    assert.equal(evaluateWithoutReview({ check: { ...passed, candidate: 'd0' }, change: 'yes', roundsLeft: 0, repeated: false, candidate: cand }).reason, 'candidate_changed')
    assert.equal(evaluateWithoutReview({ check: passed, change: 'yes', roundsLeft: 0, repeated: false, candidate: { ...cand, attribution: 'overlap' } }).reason, 'attribution_overlap')
  })

  test('pendência sem revisora permite a conferência humana; teste depois da entrega reavalia só com os fatos do host', () => {
    const task = { v: 1, id: 't', goal: 'g', attempt: 1, revision: 1, state: 'pending', reason: 'reviewer_unrestricted', noReviewer: 'no_read_only_mode', createdAt: 0, updatedAt: 0,
      writer: 'w', reviewer: 'r', cwd: 'C:/p', connectionId: 'local', config: { command: 'npm test', timeoutSec: 600, maxRounds: 3 }, criteria: [], rounds: [{ revision: 1 }],
      delivered: true, change: 'yes', check: passed } as unknown as TeamTask
    // Com comando configurado, a conferência humana existe depois de o teste passar nesta versão (POST-001).
    assert.equal(canConfirm(task), true)
    assert.equal(canConfirm({ ...task, check: undefined }), false)
    const failed = withLaterCheck(task, { status: 'failed', origin: 'host', revision: 1, command: 'npm test', exitCode: 1, at: 2 })
    assert.equal(failed.state, 'vetoed')
    assert.equal(canConfirm(failed), false)
    assert.equal(withLaterCheck(task, { ...passed, at: 3 }).reason, 'reviewer_unrestricted')
  })

  test('pasta diferente depois do parecer tem precedência sobre aceite, correção e veto', () => {
    const accept = { status: 'valid', protocol: 'v1', decision: 'accept', criteria: ['c1'], findings: [] } as any
    const revise = { ...accept, decision: 'revise', findings: ['c1: faltou'] }
    const base = { check: passed, change: 'yes' as const, revision: 1, roundsLeft: 2, repeated: false, criteria: [{ id: 'c1', text: 'x', source: 'plan' as const }],
      coverage: {}, results: { check: passed }, candidate: { ...cand, reviewed: 'd1' } }
    assert.equal(evaluateRound({ ...base, review: accept, afterReview: 'd1' }).state, 'test_passed')
    for (const review of [accept, revise]) assert.equal(evaluateRound({ ...base, review, afterReview: 'd2' }).reason, 'changed_during_review')
    const vetoCheck: CheckRecord = { status: 'failed', origin: 'host', revision: 1, command: 'npm test', exitCode: 1, at: 1 }
    assert.deepEqual(evaluateRound({ ...base, check: vetoCheck, results: { check: vetoCheck }, review: accept, afterReview: 'd2' }).next, 'stop')
    assert.equal(evaluateRound({ ...base, review: accept, afterReview: null }).reason, 'diff_incomplete')
    // Sem candidato (sem git): nada a conferir, segue o contrato anterior.
    assert.equal(evaluateRound({ ...base, candidate: undefined, review: accept, afterReview: 'd2' }).state, 'test_passed')
  })
})
