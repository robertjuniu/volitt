// POST-017 (auditoria pós-implementação): a identidade autorizada do verificador tem de cobrir o ciclo que roda.
// `npm test` roda pretest, test e posttest; `npm run x` roda prex, x e postx; o .npmrc do projeto muda a execução; o
// interpretador carrega a entrada resolvida (sem extensão, -r/--import); o Makefile inclui outros arquivos e as
// receitas citam scripts. Mudança numa dessas entradas depois da autorização tem de impedir o teste automático antes de
// o processo começar (script_changed), com o que mudou à vista. Opções que rodam scripts de outra pasta (workspaces,
// filtro, prefixo) e autorização de uma versão anterior ficam como identidade desconhecida. Ferramentas instaladas cujo
// conteúdo o app não confere ficam identificadas. Controle: nada mudou, o teste roda e passa.
// Cobertura: processo principal real (commandIdentity, CheckAuthStore, runAuthorizedCheck) com fixtures inertes; os
// comandos que rodam só gravam um marcador na pasta temporária. O motor (useEngine) com IPC simulado leva o resultado ao
// cartão.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import { CheckAuthStore, commandIdentity, compareIdentity, runAuthorizedCheck } from '../src/main/checks.ts'
import type { AppState } from '../src/renderer/src/state.ts'
import type { TeamTask } from '../src/shared/acceptance.ts'
import type { Connection } from '../src/shared/types.ts'
import { taskView } from '../src/renderer/src/task-view.ts'
import { makeConv, makeProfile, makeState } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { resetApi, respond } from './support/window.ts'

const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
type T = { after: (fn: () => void) => void }
function fixture(t: T, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'volitt-p017-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  for (const [f, body] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), body) }
  return dir
}
/** Comando inerte: só grava um marcador na pasta (prova de que rodou). */
const mark = (name: string) => `node -e "require('fs').writeFileSync('${name}','x')"`
const pkg = (scripts: Record<string, string>) => JSON.stringify({ name: 'fixture', private: true, scripts }, null, 1)
function authorized(dir: string, command: string) {
  const store = new CheckAuthStore(undefined, 'win32')
  const r = store.authorize({ profileId: 'p1', connection: local, path: dir, command, timeoutSec: 120 })
  assert.equal(r.ok, true)
  return { store, authId: (r as { authId: string }).authId }
}
const run = (a: ReturnType<typeof authorized>, dir: string) => runAuthorizedCheck(a.store, { authId: a.authId, cwd: dir }, { listWorktrees: async () => [] })
const ran = (dir: string, ...names: string[]) => names.map((n) => existsSync(join(dir, n)))

describe('POST-017 · etapas do ciclo do gerenciador', () => {
  test('pretest criado depois da autorização: o teste não roda e o cartão diz o que mudou', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test')
    writeFileSync(join(dir, 'package.json'), pkg({ pretest: mark('pre-ran.txt'), test: mark('test-ran.txt') }))
    const r = await run(a, dir)
    assert.deepEqual([r.status, r.reason], ['not_run', 'script_changed'])
    assert.deepEqual(r.scope?.changed, ['package.json › pretest'])
    assert.deepEqual(ran(dir, 'pre-ran.txt', 'test-ran.txt'), [false, false], 'nenhum processo começou')
  })

  test('posttest criado depois da autorização: o mesmo', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test')
    writeFileSync(join(dir, 'package.json'), pkg({ test: mark('test-ran.txt'), posttest: mark('post-ran.txt') }))
    const r = await run(a, dir)
    assert.deepEqual([r.status, r.reason, r.scope?.changed], ['not_run', 'script_changed', ['package.json › posttest']])
    assert.deepEqual(ran(dir, 'post-ran.txt', 'test-ran.txt'), [false, false])
  })

  test('npm run check: precheck faz parte da identidade, e também o que o corpo chama (npm run build → prebuild)', (t) => {
    const dir = fixture(t, { 'package.json': pkg({ check: 'npm run build && node verifica.js', build: 'node build.js' }), 'verifica.js': '', 'build.js': '' })
    const before = commandIdentity('npm run check', dir)
    writeFileSync(join(dir, 'package.json'), pkg({ precheck: 'node x.js', check: 'npm run build && node verifica.js', build: 'node build.js' }))
    assert.equal(compareIdentity(before, commandIdentity('npm run check', dir)), 'changed')
    writeFileSync(join(dir, 'package.json'), pkg({ check: 'npm run build && node verifica.js', prebuild: 'node x.js', build: 'node build.js' }))
    assert.equal(compareIdentity(before, commandIdentity('npm run check', dir)), 'changed')
  })

  test('.npmrc criado depois da autorização muda a execução do npm: o teste não roda', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test')
    writeFileSync(join(dir, '.npmrc'), 'loglevel=warn\n')
    const r = await run(a, dir)
    assert.deepEqual([r.status, r.reason, r.scope?.changed], ['not_run', 'script_changed', ['.npmrc']])
    assert.deepEqual(ran(dir, 'test-ran.txt'), [false])
  })

  test('opção que roda scripts de outra pasta (workspaces): identidade desconhecida, nada roda', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test --workspaces')
    const r = await run(a, dir)
    assert.deepEqual([r.status, r.reason, r.scope?.unknown], ['not_run', 'identity_unknown', ['--workspaces']])
    assert.deepEqual(ran(dir, 'test-ran.txt'), [false])
  })
})

describe('POST-017 · referências indiretas', () => {
  test('entrada sem extensão (node scripts/run): o arquivo resolvido entra na identidade', (t) => {
    const dir = fixture(t, { 'scripts/run.js': 'process.exit(0)\n' })
    const before = commandIdentity('node scripts/run', dir)
    assert.ok(before.items.some((i) => i.file === 'scripts/run.js'))
    writeFileSync(join(dir, 'scripts', 'run.js'), 'process.exit(0) // mudou\n')
    assert.equal(compareIdentity(before, commandIdentity('node scripts/run', dir)), 'changed')
  })

  test('módulo carregado antes do teste (-r ./setup, --import ./hook): entra na identidade', (t) => {
    const dir = fixture(t, { 'setup.js': '', 'hook.mjs': '', 'test.js': '' })
    const before = commandIdentity('node -r ./setup --import ./hook.mjs test.js', dir)
    assert.deepEqual(before.items.map((i) => i.file).sort(), ['hook.mjs', 'setup.js', 'test.js'])
    writeFileSync(join(dir, 'setup.js'), 'globalThis.x = 1\n')
    assert.equal(compareIdentity(before, commandIdentity('node -r ./setup --import ./hook.mjs test.js', dir)), 'changed')
  })

  test('make: arquivo incluído e script citado numa receita entram na identidade', (t) => {
    const dir = fixture(t, { Makefile: 'include regras.mk\ntest:\n\tnode scripts/confere.js\n', 'regras.mk': 'X = 1\n', 'scripts/confere.js': '' })
    const before = commandIdentity('make test', dir)
    assert.deepEqual(before.items.map((i) => i.file), ['Makefile', 'regras.mk', 'scripts/confere.js'])
    writeFileSync(join(dir, 'regras.mk'), 'X = 2\n')
    assert.equal(compareIdentity(before, commandIdentity('make test', dir)), 'changed')
    writeFileSync(join(dir, 'regras.mk'), 'X = 1\n'); writeFileSync(join(dir, 'scripts', 'confere.js'), 'mudou\n')
    assert.equal(compareIdentity(before, commandIdentity('make test', dir)), 'changed')
  })

  test('ferramenta instalada (vitest, npx, python -m pytest): o conteúdo não é conferido, e isso fica identificado', (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: 'vitest run', e2e: 'npx playwright test' }) })
    assert.deepEqual(commandIdentity('npm test', dir).uncovered, ['vitest'])
    assert.deepEqual(commandIdentity('npm run e2e', dir).uncovered, ['npx playwright'])
    assert.deepEqual(commandIdentity('python -m pytest -q', dir).uncovered, ['python -m pytest'])
  })
})

describe('POST-017 · autorização anterior e controle', () => {
  test('autorização gravada por uma versão anterior (sem o ciclo): pede nova autorização, nada roda', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test')
    // O formato antigo: só o corpo do script, sem versão.
    const auth = a.store.get(a.authId)!
    auth.identity = { items: [{ kind: 'script', file: 'package.json', name: 'test', body: mark('test-ran.txt') }], unknown: [] }
    const r = await run(a, dir)
    assert.deepEqual([r.status, r.reason, r.scope?.outdated], ['not_run', 'identity_unknown', true])
    assert.deepEqual(ran(dir, 'test-ran.txt'), [false])
  })

  test('controle: nada mudou: o teste roda e passa, e o recibo diz o que foi conferido', async (t) => {
    const dir = fixture(t, { 'package.json': pkg({ test: mark('test-ran.txt') }) })
    const a = authorized(dir, 'npm test')
    const r = await run(a, dir)
    assert.equal(r.status, 'passed', r.output)
    assert.deepEqual(ran(dir, 'test-ran.txt'), [true])
    assert.deepEqual(r.scope?.checked, ['package.json › pretest', 'package.json › test', 'package.json › posttest', '.npmrc'])
    assert.deepEqual(r.scope?.unchecked, [])
  })

  test('controle: pretest que já existia na autorização roda junto, e mudança fora dos scripts (dependencies) não bloqueia', async (t) => {
    const scripts = { pretest: mark('pre-ran.txt'), test: mark('test-ran.txt') }
    const dir = fixture(t, { 'package.json': pkg(scripts) })
    const a = authorized(dir, 'npm test')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, scripts, dependencies: { 'left-pad': '1.3.0' } }, null, 1))
    const r = await run(a, dir)
    assert.equal(r.status, 'passed', r.output)
    assert.deepEqual(ran(dir, 'pre-ran.txt', 'test-ran.txt'), [true, true])
  })
})

// ---------- O resultado chega ao cartão ----------
type Pending = { req: any; done: (text: string) => void }
let pend: Pending[] = []
beforeEach(() => {
  resetApi(); pend = []
  respond('run', (req: any) => new Promise((res) => pend.push({ req, done: (text) => res({ ok: true, text }) })) as any)
  respond('gitSnapshot', ((cwd: string) => Promise.resolve({ v: 1, ok: true, root: cwd, head: 'h0', base: 'h0', branch: 'main', dirty: [], complete: true, at: 1 })) as any)
  respond('gitCandidate', ((base: any) => Promise.resolve({ v: 1, ok: true, complete: true, attribution: 'ok', files: [{ path: 'package.json', status: 'modified', sha: 's1' }], preexisting: 0,
    head: 'h0', headMoved: false, indexChanged: false, digest: 'd1', at: 1, stat: 'M package.json', diff: '', diffTruncated: false, root: base.root })) as any)
})
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const soloState = (): AppState => {
  const s = makeState({ profiles: [makeProfile({ testCommand: 'npm test', checkAuthId: 'auth1', maxRounds: 1 })], conversations: [makeConv({ profileId: 'p1', target: 'team' })] })
  return { ...s, conversations: s.conversations.map((c) => ({ ...c, autoReview: false })) }
}

describe('POST-017 · pelo motor: o cartão mostra o que mudou', () => {
  test('script_changed com o que mudou: a tarefa fica pendente e o cartão lista a entrada', async () => {
    respond('checkRun', (() => Promise.resolve({ status: 'not_run', reason: 'script_changed', command: 'npm test', cwd: 'C:/projeto', timeoutSec: 600,
      scope: { checked: ['package.json › pretest', 'package.json › test', 'package.json › posttest', '.npmrc'], unchecked: [], changed: ['package.json › pretest'] } })) as any)
    const m = mountEngine(soloState())
    const go = m.engine.runTeam('c1', 'mexer')
    await tick(); pend.shift()!.done('feito')
    await go
    await tick(30)
    const tk = m.state().conversations[0].tasks!.at(-1)! as TeamTask
    assert.deepEqual([tk.state, tk.reason], ['pending', 'check_script_changed'])
    assert.deepEqual(tk.check?.scope?.changed, ['package.json › pretest'])
    const fact = taskView(tk, { hasCheck: true, canAutoCheck: true }).facts.find((f) => f.label === 'Teste')!
    assert.match(fact.detail ?? '', /mudou desde a autorização: package\.json › pretest/)
  })
})
