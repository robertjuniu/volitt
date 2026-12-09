// Branch separada de um lado da conversa (src/main/worktree.ts, E3 · T14): git worktree com argumentos fixos.
// Git simulado por argumentos e, no fim, git de verdade num clone raso deste repositório (nenhum commit criado).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, test } from 'node:test'
import { gitRunFor, sshGitLine, type GitRun } from '../src/main/gitdiff.ts'
import { addWorktree, validBranch, worktreePath } from '../src/main/worktree.ts'

/** Git falso: responde por argumentos e guarda as chamadas. */
function fakeGit(answer: (args: string[]) => { code?: number; stdout?: string; stderr?: string }) {
  const calls: string[][] = []
  const run: GitRun = async (args) => { calls.push(args); const r = answer(args); return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' } }
  return { run, calls }
}

describe('nome da branch', () => {
  test('aceita o nome que a conversa gera', () => {
    for (const b of ['volitt/minha-conversa-a-1f3c', 'volitt/conversa-b-0a9z', 'feature_1.2/x']) assert.equal(validBranch(b), true, b)
  })

  test('recusa opção, caminho relativo, metacaractere de shell e formato que o git não aceita', () => {
    for (const b of ['-b', '--force', '/abs', 'a/', 'a.', 'a.lock', 'a..b', '../x', 'a//b', 'a/.oculta', '.oculta', 'a b', 'a;rm -rf ~', '$(whoami)', '`id`', 'a"b', "a'b", 'a&b', 'a|b', '', 'x'.repeat(201)])
      assert.equal(validBranch(b), false, b)
    for (const b of [undefined, null, 1, ['a']]) assert.equal(validBranch(b), false, String(b))
  })
})

describe('worktree com argumentos fixos', () => {
  test('pasta ao lado do repositório, com a branch sem barras', () => {
    assert.equal(worktreePath('C:/Users/u/proj', 'volitt/x-a-1'), 'C:/Users/u/proj-volitt/volitt-x-a-1')
    assert.equal(worktreePath('/home/u/proj', 'volitt/x-a-1'), '/home/u/proj-volitt/volitt-x-a-1')
  })

  test('acha a raiz e cria a branch: cada parte é um argumento, a pasta vem depois de "--"', async () => {
    const g = fakeGit((a) => ({ stdout: a[0] === 'rev-parse' ? "C:/Users/u/it's a&b\n" : '' }))
    assert.deepEqual(await addWorktree(g.run, 'volitt/x-a-1'), { ok: true, path: "C:/Users/u/it's a&b-volitt/volitt-x-a-1" })
    assert.deepEqual(g.calls, [['rev-parse', '--show-toplevel'], ['worktree', 'add', '-b', 'volitt/x-a-1', '--', "C:/Users/u/it's a&b-volitt/volitt-x-a-1"]])
  })

  test('nome inválido não chega ao git', async () => {
    const g = fakeGit(() => ({}))
    assert.deepEqual(await addWorktree(g.run, 'x; rm -rf ~'), { ok: false, error: 'Nome de branch inválido.' })
    assert.equal(g.calls.length, 0)
  })

  test('pasta fora de um repositório: não tenta criar nada', async () => {
    const g = fakeGit(() => ({ code: 128, stderr: 'fatal: not a git repository' }))
    assert.deepEqual(await addWorktree(g.run, 'volitt/x-a-1'), { ok: false, error: 'Esta pasta não é um repositório git.' })
    assert.equal(g.calls.length, 1)
  })

  test('falha do git: mostra a última linha do erro', async () => {
    const g = fakeGit((a) => (a[0] === 'rev-parse' ? { stdout: '/home/u/proj\n' } : { code: 255, stderr: "Preparing worktree\nfatal: a branch named 'volitt/x-a-1' already exists\n" }))
    assert.deepEqual(await addWorktree(g.run, 'volitt/x-a-1'), { ok: false, error: "fatal: a branch named 'volitt/x-a-1' already exists" })
  })

  test('SSH: a pasta com aspas e espaço vai entre aspas simples para o sh do servidor', () => {
    assert.equal(sshGitLine(['worktree', 'add', '-b', 'volitt/x-a-1', '--', "/home/u/it's x-volitt/volitt-x-a-1"]),
      "git 'worktree' 'add' '-b' 'volitt/x-a-1' '--' '/home/u/it'\\''s x-volitt/volitt-x-a-1'")
  })
})

describe('worktree com git de verdade (clone raso deste repositório)', () => {
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()

  test('cria a branch na pasta ao lado, com aspas, espaço e & no nome da pasta, sem mexer no repositório', async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'volitt-wt-'))
    t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }))
    const dir = join(base, "it's a&b")
    try { execFileSync('git', ['clone', '-q', '--depth', '1', '--no-tags', pathToFileURL(repoRoot).href, dir], { stdio: 'pipe' }) } catch { return t.skip('clone indisponível') }
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
    const status = git(dir, 'status', '--porcelain')
    const run = gitRunFor({ id: 'local', kind: 'local' } as any, dir, 60000)

    const r = await addWorktree(run, 'volitt/teste-a-0001')
    assert.equal(r.ok, true, JSON.stringify(r))
    const path = (r as { path: string }).path
    assert.equal(path, `${git(dir, 'rev-parse', '--show-toplevel')}-volitt/volitt-teste-a-0001`)
    assert.ok(existsSync(join(path, 'package.json')))
    assert.equal(git(path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'volitt/teste-a-0001')
    assert.equal(git(dir, 'status', '--porcelain'), status, 'a pasta principal fica como estava')

    const again = await addWorktree(run, 'volitt/teste-a-0001')
    assert.equal(again.ok, false)
    assert.match((again as { error: string }).error, /volitt\/teste-a-0001/)
  })
})
