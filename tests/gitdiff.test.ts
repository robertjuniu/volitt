// Diff da pasta sem candidato (src/main/gitdiff.ts, E3 · T14): comandos git com argumentos fixos montados no
// processo principal. Git simulado por argumentos (os casos que antes passavam pelo canal genérico de shell).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { diffFromGit, sshGitLine, tailOut, type GitRun } from '../src/main/gitdiff.ts'

const LS_NEW = ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard']
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i])

/** Git falso: responde por argumentos e guarda as chamadas. */
function fakeGit(answer: (args: string[]) => { code?: number; stdout?: string }) {
  const calls: string[][] = []
  const run: GitRun = async (args) => { calls.push(args); const r = answer(args); return { code: r.code ?? 0, stdout: r.stdout ?? '' } }
  return { run, calls }
}
const isStat = (a: string[]) => a.includes('--stat')
const isNew = (a: string[]) => same(a, LS_NEW)
const isNoIndex = (a: string[]) => a.includes('--no-index')

describe('diff da pasta com argumentos fixos', () => {
  test('stat vazio e nada fora do git dá texto vazio e não pede o diff completo', async () => {
    const g = fakeGit(() => ({ stdout: '  \n' }))
    assert.deepEqual(await diffFromGit(g.run), { ok: true, text: '', stat: '', paths: [] })
    assert.deepEqual(g.calls, [['--no-pager', 'diff', '--stat'], LS_NEW])
  })

  test('git com erro: não deu para observar', async () => {
    const g = fakeGit(() => ({ code: 128, stdout: 'fatal: not a git repository' }))
    assert.equal((await diffFromGit(g.run)).ok, false)
  })

  test('junta o stat e o diff, cortando o diff em 6000 caracteres', async () => {
    const g = fakeGit((a) => ({ stdout: isStat(a) ? ' soma.ts | 2 +-\n 1 file changed\n' : isNew(a) ? '' : 'd'.repeat(7000) }))
    const r = await diffFromGit(g.run)
    assert.equal(r.text, `soma.ts | 2 +-\n 1 file changed\n\n${'d'.repeat(6000)}`)
    assert.deepEqual(r.paths, ['soma.ts'])
    assert.deepEqual(g.calls.at(-1), ['--no-pager', 'diff'])
  })

  test('arquivo novo: nome vai como argumento separado depois de "--"; nada passa por git add', async () => {
    const g = fakeGit((a) => ({ stdout: isNew(a) ? "it's.ts\n-x.ts\n" : isNoIndex(a) ? '+novo\n' : '' }))
    const r = await diffFromGit(g.run)
    assert.equal(r.text, "Arquivos novos, fora do git:\n it's.ts\n -x.ts\n\n+novo\n+novo\n")
    assert.deepEqual(g.calls.filter(isNoIndex), [['--no-pager', 'diff', '--no-index', '--', '/dev/null', "it's.ts"], ['--no-pager', 'diff', '--no-index', '--', '/dev/null', '-x.ts']])
    assert.ok(g.calls.every((a) => !a.includes('add')))
  })

  test('nome entre aspas na saída do git (caractere especial) fica só na lista', async () => {
    const g = fakeGit((a) => ({ stdout: isNew(a) ? '"tab\\there.ts"\n' : '' }))
    const r = await diffFromGit(g.run)
    assert.match(r.text, /Arquivos novos/)
    assert.equal(g.calls.filter(isNoIndex).length, 0)
  })

  test('arquivo novo grande demais: o trecho cortado não entra como conteúdo, só o aviso com o nome', async () => {
    const g = fakeGit((a) => ({ stdout: isNew(a) ? '…\npedaço-de-nome.txt\ngrande.txt\n' : isNoIndex(a) ? '…\n+linha do meio do arquivo\n+outra\n' : '' }))
    const r = await diffFromGit(g.run)
    assert.equal(r.text, 'Arquivos novos, fora do git:\n (… lista cortada no início)\n grande.txt\n\n(arquivo novo grande.txt: grande demais, conteúdo omitido)\n')
  })

  test('diff dos rastreados cortado no início: começa no próximo arquivo inteiro, com aviso', async () => {
    const g = fakeGit((a) => ({ stdout: isStat(a) ? ' a.ts | 900 +\n b.ts | 1 +\n' : isNew(a) ? '' : '…\n+meio de a.ts\n+fim de a.ts\ndiff --git a/b.ts b/b.ts\n+b\n' }))
    assert.equal((await diffFromGit(g.run)).text,
      'a.ts | 900 +\n b.ts | 1 +\n\n(diff dos arquivos rastreados: grande demais, o início foi omitido)\ndiff --git a/b.ts b/b.ts\n+b\n')
  })

  test('SSH: cada argumento entre aspas simples para o sh do servidor', () => {
    assert.equal(sshGitLine(['--no-pager', 'diff', '--no-index', '--', '/dev/null', "it's; rm -rf ~.ts"]),
      "git '--no-pager' 'diff' '--no-index' '--' '/dev/null' 'it'\\''s; rm -rf ~.ts'")
  })

  test('saída local grande fica com o fim, marcada como cortada (igual ao runShell)', () => {
    assert.equal(tailOut('abc', 5), 'abc')
    assert.equal(tailOut('abcdefgh', 3), '…\nfgh')
  })
})
