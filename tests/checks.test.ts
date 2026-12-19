// Teste do projeto no processo principal (src/main/checks.ts): autorização do comando confirmado, destino, identidade
// do script e execução real com fixtures benignas (uma passa, outra falha, outra expira). Nada aqui cria commits.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import {
  CheckAuthStore, allowedDestination, commandIdentity, compareIdentity, runAuthorizedCheck, splitCommand, suggestCheck
} from '../src/main/checks.ts'
import type { Connection } from '../src/shared/types.ts'
import { captureCandidate, captureSnapshot } from '../src/main/candidate.ts'

const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
const ssh: Connection = { id: 'vps', name: 'VPS', kind: 'ssh', host: 'example.invalid' }

/** Pasta temporária com os arquivos pedidos (removida no fim do teste). */
function fixture(t: { after: (fn: () => void) => void }, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'volitt-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  for (const [f, body] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), body) }
  return dir
}
const pkg = (test: string) => JSON.stringify({ name: 'fixture', private: true, scripts: { test } })
const authorize = (store: CheckAuthStore, dir: string, command: string, timeoutSec = 60) => {
  const r = store.authorize({ profileId: 'p1', connection: local, path: dir, command, timeoutSec })
  assert.ok(r.ok, JSON.stringify(r))
  return (r as { authId: string }).authId
}
const win = { platform: 'win32' }

describe('splitCommand', () => {
  test('separa trechos por &&, ||, ;, | e & e respeita aspas', () => {
    assert.deepEqual(splitCommand('npm.cmd run typecheck && node "tests/a b.mjs" || echo x; a | b'),
      [['npm.cmd', 'run', 'typecheck'], ['node', 'tests/a b.mjs'], ['echo', 'x'], ['a'], ['b']])
    assert.deepEqual(splitCommand(`node -e "process.exit(0)"`), [['node', '-e', 'process.exit(0)']])
  })
})

describe('commandIdentity', () => {
  test('npm test: pre, corpo e pós do script, os arquivos que ele cita e o .npmrc; glob não conta', (t) => {
    const dir = fixture(t, { 'package.json': pkg('node --import ./tests/support/register.mts --test "tests/**/*.test.ts"'), 'tests/support/register.mts': 'x' })
    const id = commandIdentity('npm test', dir)
    assert.deepEqual(id.unknown, [])
    // POST-017: o ciclo do npm (pretest, test, posttest) e a configuração do projeto entram na identidade.
    assert.deepEqual(id.items.map((i) => [i.kind, i.file, i.kind === 'script' ? i.name : '']),
      [['script', 'package.json', 'pretest'], ['script', 'package.json', 'test'], ['file', 'tests/support/register.mts', ''], ['script', 'package.json', 'posttest'], ['file', '.npmrc', '']])
  })

  test('make usa o Makefile; ferramenta global (pytest, cargo test) não tem script do projeto', (t) => {
    const dir = fixture(t, { Makefile: 'test:\n\techo ok\n' })
    assert.deepEqual(commandIdentity('make test', dir).items.map((i) => i.file), ['Makefile'])
    assert.deepEqual(commandIdentity('pytest -q', dir).items, [])
    assert.deepEqual(commandIdentity('cargo test', dir).items, [])
  })

  test('script citado que ainda não existe muda de identidade quando a tarefa o cria', (t) => {
    const dir = fixture(t)
    const before = commandIdentity('node scripts/check.mjs', dir)
    writeFileSync(join(dir, 'check.mjs'), 'x'); mkdirSync(join(dir, 'scripts')); writeFileSync(join(dir, 'scripts', 'check.mjs'), 'process.exit(0)')
    assert.equal(compareIdentity(before, commandIdentity('node scripts/check.mjs', dir)), 'changed')
  })

  test('package.json inválido: não dá para conferir', (t) => {
    const dir = fixture(t, { 'package.json': '{ quebrado' })
    assert.equal(compareIdentity(commandIdentity('npm test', dir), commandIdentity('npm test', dir)), 'unknown')
  })
})

describe('CheckAuthStore.authorize', () => {
  test('só Windows local: SSH e outra plataforma ficam no fluxo manual', (t) => {
    const dir = fixture(t)
    assert.deepEqual(new CheckAuthStore(undefined, 'win32').authorize({ profileId: 'p1', connection: ssh, path: dir, command: 'npm test', timeoutSec: 60 }), { ok: false, reason: 'unsupported' })
    assert.deepEqual(new CheckAuthStore(undefined, 'linux').authorize({ profileId: 'p1', connection: local, path: dir, command: 'npm test', timeoutSec: 60 }), { ok: false, reason: 'unsupported' })
  })

  test('recusa tempo fora de 1–3.600 s, comando vazio ou com quebra de linha e pasta inexistente', (t) => {
    const dir = fixture(t), store = new CheckAuthStore(undefined, 'win32')
    for (const [command, timeoutSec] of [['npm test', 0], ['npm test', 3601], ['npm test', 1.5], ['', 60], ['npm test\ndel x', 60]] as const) {
      assert.deepEqual(store.authorize({ profileId: 'p1', connection: local, path: dir, command, timeoutSec }), { ok: false, reason: 'invalid' }, `${command} ${timeoutSec}`)
    }
    assert.deepEqual(store.authorize({ profileId: 'p1', connection: local, path: join(dir, 'nao-existe'), command: 'npm test', timeoutSec: 60 }), { ok: false, reason: 'destination' })
  })

  test('mesma configuração devolve a mesma autorização; outra cria uma nova; fica gravada para a próxima sessão', (t) => {
    const dir = fixture(t, { 'package.json': pkg('node -e "process.exit(0)"') })
    const file = join(dir, 'auth', 'checks.json')
    const store = new CheckAuthStore(file, 'win32')
    const a = authorize(store, dir, 'npm test')
    assert.equal(authorize(store, dir, 'npm test'), a)
    const b = authorize(store, dir, 'npm test', 120)
    assert.notEqual(b, a)
    const reloaded = new CheckAuthStore(file, 'win32')
    assert.equal(reloaded.get(a)?.command, 'npm test')
    assert.equal(reloaded.get(b)?.timeoutSec, 120)
  })
})

describe('runAuthorizedCheck com o executor real', () => {
  test('fixture que passa: npm test com saída zero', async (t) => {
    const dir = fixture(t, { 'package.json': pkg(`node -e "console.log('ok soma')"`) })
    const store = new CheckAuthStore(undefined, 'win32')
    const r = await runAuthorizedCheck(store, { authId: authorize(store, dir, 'npm test'), cwd: dir }, win)
    assert.equal(r.status, 'passed', r.output)
    assert.equal(r.exitCode, 0)
    assert.match(r.output!, /ok soma/)
    assert.equal(r.command, 'npm test')
  })

  test('fixture que falha: código diferente de zero, com a saída', async (t) => {
    const dir = fixture(t)
    const store = new CheckAuthStore(undefined, 'win32')
    const r = await runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "console.log('FAIL soma'); process.exit(3)"`), cwd: dir }, win)
    assert.deepEqual([r.status, r.exitCode], ['failed', 3])
    assert.match(r.output!, /FAIL soma/)
  })

  test('fixture que expira: tempo máximo de 1 s', async (t) => {
    const dir = fixture(t)
    const store = new CheckAuthStore(undefined, 'win32')
    const r = await runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "setTimeout(() => {}, 20000)"`, 1), cwd: dir }, win)
    assert.equal(r.status, 'timed_out')
  })

  test('Parar interrompe: resultado cancelado', async (t) => {
    const dir = fixture(t)
    const store = new CheckAuthStore(undefined, 'win32')
    let kill!: () => void
    const p = runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "setTimeout(() => {}, 20000)"`), cwd: dir }, { ...win, onKill: (k) => { kill = k } })
    await new Promise((r) => setTimeout(r, 300)); kill()
    assert.equal((await p).status, 'cancelled')
  })

  test('script do teste alterado depois da autorização: não roda e pede nova autorização', async (t) => {
    const dir = fixture(t, { 'package.json': pkg('node -e "process.exit(0)"') })
    const store = new CheckAuthStore(undefined, 'win32')
    const authId = authorize(store, dir, 'npm test')
    writeFileSync(join(dir, 'package.json'), pkg(`node -e "require('fs').writeFileSync('ran.txt', 'x')"`))
    const r = await runAuthorizedCheck(store, { authId, cwd: dir }, win)
    assert.deepEqual([r.status, r.reason], ['not_run', 'script_changed'])
    assert.equal(existsSync(join(dir, 'ran.txt')), false, 'o script alterado não rodou')
  })

  test('pasta fora do projeto autorizado não roda; worktree do projeto roda', async (t) => {
    const dir = fixture(t), other = fixture(t)
    const store = new CheckAuthStore(undefined, 'win32')
    const authId = authorize(store, dir, 'node -e "process.exit(0)"')
    assert.deepEqual(Object.values(await runAuthorizedCheck(store, { authId, cwd: other }, { ...win, listWorktrees: async () => [] })).slice(0, 2), ['not_run', 'destination'])
    const r = await runAuthorizedCheck(store, { authId, cwd: other }, { ...win, listWorktrees: async () => [dir, other] })
    assert.equal(r.status, 'passed')
  })

  test('autorização desconhecida e plataforma fora do Windows não rodam nada', async (t) => {
    const dir = fixture(t)
    const store = new CheckAuthStore(undefined, 'win32')
    assert.deepEqual(await runAuthorizedCheck(store, { authId: 'inventada', cwd: dir }, win), { status: 'not_run', reason: 'not_authorized', detail: undefined })
    const authId = authorize(store, dir, 'node -e "process.exit(0)"')
    assert.equal((await runAuthorizedCheck(store, { authId, cwd: dir }, { platform: 'linux' })).reason, 'unsupported')
  })
})

describe('runAuthorizedCheck vinculado ao candidato (git de verdade, sem commits)', () => {
  /** Repositório nascente com a entrega já feita: devolve a pasta e como recalcular o digest do candidato. */
  async function delivered(t: { after: (fn: () => void) => void }) {
    const dir = fixture(t)
    execFileSync('git', ['-C', dir, 'init', '-q'], { stdio: 'pipe' })
    const base = await captureSnapshot(dir)
    writeFileSync(join(dir, 'soma.js'), 'module.exports = (a, b) => a + b\n')
    const bind = async () => { const c = await captureCandidate(base); return c.ok ? c.digest : null }
    return { dir, bind, digest: (await bind())! }
  }

  test('pasta igual antes e depois: o resultado leva o digest do candidato', async (t) => {
    const { dir, bind, digest } = await delivered(t)
    const store = new CheckAuthStore(undefined, 'win32')
    const r = await runAuthorizedCheck(store, { authId: authorize(store, dir, 'node -e "process.exit(0)"'), cwd: dir, expect: digest }, { ...win, bind })
    assert.deepEqual([r.status, r.candidate], ['passed', digest])
  })

  test('a pasta mudou depois da entrega: não roda', async (t) => {
    const { dir, bind, digest } = await delivered(t)
    writeFileSync(join(dir, 'soma.js'), 'module.exports = () => 4\n')
    const store = new CheckAuthStore(undefined, 'win32')
    const r = await runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "require('fs').writeFileSync('ran.txt', 'x')"`), cwd: dir, expect: digest }, { ...win, bind })
    assert.deepEqual([r.status, r.reason], ['not_run', 'candidate_changed'])
    assert.equal(existsSync(join(dir, 'ran.txt')), false, 'o comando não rodou')
  })

  test('o teste mexeu na pasta: sucesso vira sem conclusão; falha continua falha', async (t) => {
    const { dir, bind, digest } = await delivered(t)
    const store = new CheckAuthStore(undefined, 'win32')
    const ok = await runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "require('fs').writeFileSync('gerado.txt', 'x')"`), cwd: dir, expect: digest }, { ...win, bind })
    assert.deepEqual([ok.status, ok.reason, ok.candidate], ['unknown', 'candidate_changed', undefined])
    const fail = await runAuthorizedCheck(store, { authId: authorize(store, dir, `node -e "require('fs').writeFileSync('outro.txt', 'x'); process.exit(2)"`), cwd: dir, expect: (await bind())! }, { ...win, bind })
    assert.deepEqual([fail.status, fail.exitCode, fail.candidate], ['failed', 2, undefined])
    assert.match(fail.detail ?? '', /mudou durante o teste/)
  })
})

describe('allowedDestination', () => {
  test('a mesma pasta, escrita de outro jeito, é aceita', async (t) => {
    const dir = fixture(t)
    assert.ok(await allowedDestination(dir + '/', dir, async () => []))
    assert.equal(await allowedDestination(join(dir, 'sub'), dir, async () => []), null)
  })
})

describe('suggestCheck', () => {
  test('lê os arquivos da pasta e sugere, sem rodar nada', (t) => {
    const dir = fixture(t, { 'package.json': JSON.stringify({ scripts: { test: `node -e "require('fs').writeFileSync('ran.txt','x')"` } }) })
    assert.deepEqual(suggestCheck(dir), { command: 'npm test', source: 'package.json' })
    assert.equal(existsSync(join(dir, 'ran.txt')), false)
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '')
    assert.equal(suggestCheck(dir)?.command, 'pnpm test')
  })

  test('script padrão do npm init não é sugestão; Cargo e Go têm comandos próprios', (t) => {
    assert.equal(suggestCheck(fixture(t, { 'package.json': pkg('echo "Error: no test specified" && exit 1') })), null)
    assert.equal(suggestCheck(fixture(t, { 'Cargo.toml': '' }))?.command, 'cargo test')
    assert.equal(suggestCheck(fixture(t, { 'go.mod': '' }))?.command, 'go test ./...')
    assert.equal(suggestCheck(fixture(t)), null)
  })
})

// O arquivo de autorizações é JSON legível: confere o formato gravado.
test('checks.json guarda comando, tempo, pasta e identidade', (t) => {
  const dir = fixture(t, { 'package.json': pkg('node -e "process.exit(0)"') })
  const file = join(dir, 'checks.json')
  authorize(new CheckAuthStore(file, 'win32'), dir, 'npm test')
  const [a] = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(Object.keys(a).sort(), ['command', 'createdAt', 'id', 'identity', 'profileId', 'root', 'timeoutSec'])
  assert.equal(a.identity.v, 2)
  assert.equal(a.identity.items.find((i: { name?: string }) => i.name === 'test').body, 'node -e "process.exit(0)"')
})
