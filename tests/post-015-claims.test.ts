// POST-015 (auditoria pós-implementação): conferência documental. Cada promessa material do README e da política de
// assinatura tem a condição que o código aplica, e o teste liga o texto ao predicado que a sustenta: sem comando de
// teste, revisão recusada fora da matriz, login da própria CLI, auxiliar indisponível e atualização sem assinatura.
// POST015_DIR aponta para outra cópia dos documentos (usado para registrar o antes, com os arquivos do commit base).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { evaluateWithoutReview } from '../src/shared/acceptance.ts'
import { taskHeadline } from '../src/renderer/src/task-view.ts'
import { READ_ONLY_MODE, reviewAccess } from '../src/shared/review-access.ts'
import { updateTrust, type Signature } from '../src/main/release-verify.ts'
import { introText } from '../src/renderer/src/engine.ts'
import { setLang } from '../src/shared/i18n.ts'
import { makeConv, makeState } from './support/builders.ts'

const dir = process.env.POST015_DIR ?? join(import.meta.dirname, '..')
const readme = readFileSync(join(dir, 'README.md'), 'utf8').replace(/\r\n/g, '\n')
const policy = readFileSync(join(dir, 'CODE_SIGNING_POLICY.md'), 'utf8').replace(/\r\n/g, '\n')
const sig = (status: Signature['status'], subject: string | null = null): Signature => ({ status, subject, thumbprint: null, detail: status })

describe('POST-015: promessas públicas com a condição que o código aplica', () => {
  test('a Equipe não promete conclusão sozinha: o teste e o parecer são evidência e a pessoa confirma', () => {
    assert.doesNotMatch(readme, /until the reviewer approves/)
    assert.match(readme, /then \*\*you\*\* confirm the change/)
    assert.match(readme, /the task is done only when you confirm it/)
    const passed = evaluateWithoutReview({ check: { status: 'passed', origin: 'host', revision: 1, at: 1 } as any, change: 'yes', roundsLeft: 0, repeated: false,
      candidate: { ok: true, complete: true, attribution: 'ok', digest: 'd' } as any, testFilesChanged: false, chosen: true })
    assert.notEqual(passed.state, 'verified', 'teste verde sozinho não conclui')
  })

  test('sem comando de teste: a alteração é entregue para a pessoa conferir', () => {
    assert.match(readme, /Without a test command the change is delivered for you to check/)
    const r = evaluateWithoutReview({ check: { status: 'not_configured', origin: 'host', revision: 1, at: 1 } as any, change: 'yes', roundsLeft: 0, repeated: false,
      candidate: { ok: true, complete: true, attribution: 'ok', digest: 'd' } as any, testFilesChanged: false, chosen: true })
    assert.equal(r.state, 'delivered')
    assert.match(taskHeadline({ state: 'delivered' } as any).title, /aguardando conferência/)
  })

  test('revisão só com modo só leitura conferido: as CLIs citadas são as da matriz e SSH fica de fora', () => {
    assert.doesNotMatch(readme, /The coordinator runs read-only:/)
    assert.doesNotMatch(readme, /In Team mode the coordinator is read-only;/)
    assert.match(readme, /verified \(local Windows with Claude, Codex or Gemini CLI\)/)
    assert.deepEqual(Object.keys(READ_ONLY_MODE).sort(), ['claude', 'codex', 'gemini'])
    assert.equal(reviewAccess({ kind: 'claude', connection: 'ssh', platform: 'win32' }).ok, false)
    assert.equal(reviewAccess({ kind: 'acp', connection: 'local', platform: 'win32' }).ok, false)
    assert.match(readme, /on SSH or with other CLIs Volitt skips them and tells you why/)
  })

  test('login: o da própria CLI; o README não afirma que é sempre a assinatura nem decide pelos termos do provedor', () => {
    assert.doesNotMatch(readme, /<br>\nYour subscription\./)
    assert.match(readme, /with that CLI's own login \(a subscription or another method the CLI supports\)/)
    assert.match(readme, /set by each provider's terms, not by Volitt/)
  })

  test('auxiliares: só CLIs que a conversa usa, nesta máquina; sem nenhuma, ficam as últimas falas; sugestão só para onde a pessoa mandar', () => {
    assert.doesNotMatch(readme, /use the lightest available model at low effort/)
    assert.match(readme, /a CLI the conversation already uses, on this machine \(with none, the last messages are kept instead\)/)
    assert.match(readme, /Model suggestions go only to the CLI you pick after seeing the text/)
    assert.match(policy, /only tools that conversation already uses, on this machine/)
    assert.match(policy, /checks GitHub Releases for updates/)
  })

  test('assinatura: condicional até a primeira versão assinada; leitura impossível bloqueia; sem assinatura só no ensaio', () => {
    assert.match(readme, /> The Windows installer for \[v0\.1\.5\][^\n]*published without a code signature/)
    assert.match(policy, /The signing integration is not active/)
    assert.match(policy, /\*\*Stable\*\*[^\n]*workflow stops if signing is not configured/)
    assert.match(policy, /The same happens when the signature cannot be checked/)
    assert.equal((updateTrust(sig('valid', 'CN=Volitt'), sig('unknown')) as any).reason, 'unknown')
    assert.equal(updateTrust(sig('unsigned'), sig('unsigned')).ok, true)
    assert.equal((updateTrust(sig('valid', 'CN=Volitt'), sig('unsigned')) as any).reason, 'unsigned')
  })

  test('a nota que os agentes recebem diz que a pessoa confirma, nas duas línguas', () => {
    const s = makeState({ conversations: [makeConv()] })
    setLang('en'); assert.match(introText(s, s.conversations[0], 0), /the user confirms the result/)
    setLang('pt'); assert.match(introText(s, s.conversations[0], 0), /quem confirma o resultado é o usuário/)
  })
})
