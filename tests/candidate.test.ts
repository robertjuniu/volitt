// Candidato da tarefa (src/main/candidate.ts) com git de verdade, sem criar commits: repositórios nascentes
// (só índice) e, para histórico, um clone raso deste próprio repositório (commits que já existem).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, test } from 'node:test'
import { CANDIDATE_LIMITS, captureCandidate, captureSnapshot, parseRaw } from '../src/main/candidate.ts'

type T = { after: (fn: () => void) => void; skip: (why?: string) => void }
const tmp = (t: T) => {
  const dir = mkdtempSync(join(tmpdir(), 'volitt-cand-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', encoding: 'utf8' })
/** Repositório sem commits; os arquivos pedidos entram só no índice (git add). */
function nascent(t: T, staged: Record<string, string> = {}) {
  const dir = tmp(t)
  git(dir, 'init', '-q')
  for (const [f, body] of Object.entries(staged)) { writeFileSync(join(dir, f), body); git(dir, 'add', '--', f) }
  return dir
}
/** Arquivos do .git que mudam quando algo é gravado (índice, objetos soltos, refs). */
const gitState = (dir: string) => {
  const objs = readdirSync(join(dir, '.git', 'objects'), { recursive: true }).length
  const index = existsSync(join(dir, '.git', 'index')) ? readFileSync(join(dir, '.git', 'index')).toString('base64') : ''
  return { objs, index }
}

/** Clone raso (2 commits) deste repositório: histórico que já existe, nenhum commit criado. */
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
function history(t: T) {
  const dir = tmp(t)
  try { execFileSync('git', ['clone', '-q', '--depth', '2', '--no-tags', pathToFileURL(repoRoot).href, dir], { stdio: 'pipe' }) } catch { return null }
  const tip = git(dir, 'rev-parse', 'HEAD').trim()
  let parent = ''
  try { parent = git(dir, 'rev-parse', '--verify', '-q', 'HEAD~1').trim() } catch { /* clone de um commit só */ }
  return parent ? { dir, tip, parent } : null
}

describe('captureSnapshot', () => {
  test('pasta fora de um repositório: not_git, sem base', async (t) => {
    const s = await captureSnapshot(tmp(t))
    assert.deepEqual([s.ok, s.error, s.base], [false, 'not_git', undefined])
    assert.equal((await captureCandidate(s)).error, 'base_invalid')
  })

  test('repositório nascente: a base é a árvore vazia e o que já estava no índice é preexistência', async (t) => {
    const dir = nascent(t, { 'a.txt': 'a\n' })
    const s = await captureSnapshot(dir)
    assert.equal(s.ok, true)
    assert.equal(s.head, null)
    assert.equal(s.base, git(dir, 'hash-object', '-t', 'tree', '--stdin').trim())
    assert.deepEqual(s.dirty.map((f) => f.path), ['a.txt'])
  })

  test('a captura não grava nada: índice e banco de objetos ficam iguais', async (t) => {
    const dir = nascent(t, { 'a.txt': 'a\n' })
    writeFileSync(join(dir, 'novo.txt'), 'x\n')
    const before = gitState(dir)
    const s = await captureSnapshot(dir)
    writeFileSync(join(dir, 'outro.txt'), 'y\n'); writeFileSync(join(dir, 'a.txt'), 'a2\n')
    await captureCandidate(s)
    assert.deepEqual(gitState(dir), before)
  })
})

describe('captureCandidate num repositório nascente', () => {
  test('arquivo novo, binário e mudança anterior intocada (fora do candidato)', async (t) => {
    const dir = nascent(t, { 'antigo.txt': 'já estava\n' })
    const s = await captureSnapshot(dir)
    writeFileSync(join(dir, 'novo.ts'), 'export const x = 1\n')
    writeFileSync(join(dir, 'img.bin'), Buffer.from([0x89, 0, 1, 2]))
    const c = await captureCandidate(s)
    assert.deepEqual([c.ok, c.complete, c.attribution, c.preexisting], [true, true, 'ok', 1])
    assert.deepEqual(c.files.map((f) => [f.path, f.status, !!f.binary]), [['img.bin', 'added', true], ['novo.ts', 'added', false]])
    assert.match(c.diff, /arquivo novo: novo\.ts\n\+export const x = 1/)
    assert.match(c.diff, /arquivo novo \(binário\): img\.bin, 4 bytes, sha256 [0-9a-f]{64}/)
    assert.doesNotMatch(c.diff, /já estava/)
    assert.equal(c.stat, 'A img.bin (binário)\nA novo.ts')
  })

  test('o digest identifica o conteúdo: mesmo nome com outro conteúdo muda; o mesmo conteúdo repete', async (t) => {
    const dir = nascent(t)
    const s = await captureSnapshot(dir)
    writeFileSync(join(dir, 'x.txt'), 'um\n')
    const a = await captureCandidate(s), again = await captureCandidate(s)
    writeFileSync(join(dir, 'x.txt'), 'dois\n')
    const b = await captureCandidate(s)
    assert.equal(a.digest, again.digest)
    assert.notEqual(a.digest, b.digest)
    assert.deepEqual([a.files.length, b.files.length, a.stat], [1, 1, b.stat])
  })

  test('stage: mudança que já estava no índice e foi mexida é sobreposição; git add durante a tarefa só muda o índice', async (t) => {
    const dir = nascent(t, { 'ja.txt': 'antes\n' })
    const s = await captureSnapshot(dir)
    writeFileSync(join(dir, 'nova.txt'), 'n\n'); git(dir, 'add', '--', 'nova.txt')
    const staged = await captureCandidate(s)
    assert.deepEqual([staged.attribution, staged.indexChanged, staged.files.map((f) => f.path)], ['ok', true, ['nova.txt']])
    writeFileSync(join(dir, 'ja.txt'), 'mexido pela tarefa\n')
    const over = await captureCandidate(s)
    assert.equal(over.attribution, 'overlap')
    assert.deepEqual(over.files.filter((f) => f.overlap).map((f) => f.path), ['ja.txt'])
  })

  test('mudança anterior desfeita pela tarefa também é sobreposição', async (t) => {
    const dir = nascent(t)
    writeFileSync(join(dir, 'solto.txt'), 's\n')
    const s = await captureSnapshot(dir)
    unlinkSync(join(dir, 'solto.txt'))
    const c = await captureCandidate(s)
    assert.deepEqual(c.files.map((f) => [f.path, f.status, f.overlap]), [['solto.txt', 'restored', true]])
    assert.equal(c.attribution, 'overlap')
  })

  test('nome com caractere de glob é caminho literal no diff', async (t) => {
    const dir = nascent(t, { 'a.txt': 'conteudo de a.txt\n' })
    const s = await captureSnapshot(dir)
    writeFileSync(join(dir, '[a].txt'), 'colchetes\n'); git(dir, 'add', '--', '[a].txt')
    const c = await captureCandidate(s)
    assert.deepEqual(c.files.map((f) => f.path), ['[a].txt'])
    assert.match(c.diff, /\+colchetes/)
    assert.doesNotMatch(c.diff, /conteudo de a\.txt/)
  })

  test('corte: acima do limite de arquivos fica incompleto; diff grande fica cortado com marca', async (t) => {
    const dir = nascent(t)
    const s = await captureSnapshot(dir)
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.txt`), `${'linha\n'.repeat(50)}${i}\n`)
    const few = await captureCandidate(s, { ...CANDIDATE_LIMITS, maxFiles: 3 })
    assert.deepEqual([few.complete, few.attribution], [false, 'none'])
    assert.match(few.detail ?? '', /mais de 3 arquivos/)
    const short = await captureCandidate(s, { ...CANDIDATE_LIMITS, diffChars: 200 })
    assert.deepEqual([short.complete, short.diffTruncated], [true, true])
    assert.match(short.diff, /diff cortado em 200 caracteres/)
  })

  test('erro: a pasta deixou de ser repositório depois da foto', async (t) => {
    const dir = nascent(t)
    const s = await captureSnapshot(dir)
    rmSync(join(dir, '.git'), { recursive: true, force: true })
    const c = await captureCandidate(s)
    assert.deepEqual([c.ok, c.attribution, c.digest], [false, 'none', ''])
  })
})

describe('captureCandidate com histórico existente (clone raso deste repositório)', () => {
  test('commit feito durante a tarefa entra no candidato (o diff contra o HEAD novo não mostraria nada)', async (t) => {
    const h = history(t)
    if (!h) return t.skip('clone com histórico indisponível')
    git(h.dir, 'checkout', '-q', '--detach', h.parent)
    const s = await captureSnapshot(h.dir)
    git(h.dir, 'checkout', '-q', '--detach', h.tip) // o mesmo efeito de um commit da escritora
    const c = await captureCandidate(s)
    const expected = git(h.dir, 'diff', '--name-only', '--no-renames', h.parent, h.tip).trim().split('\n').filter(Boolean).sort()
    const count = Number(git(h.dir, 'rev-list', '--count', `${h.parent}..${h.tip}`).trim())
    assert.deepEqual([c.headMoved, c.commits, c.attribution], [true, count, 'ok'])
    assert.deepEqual(c.files.map((f) => f.path).sort(), expected)
    assert.equal(git(h.dir, 'diff', '--name-only', 'HEAD').trim(), '', 'o diff contra o HEAD atual perdia a mudança')
  })

  test('HEAD fora da linha da base (volta para um commit anterior) é mudança concorrente', async (t) => {
    const h = history(t)
    if (!h) return t.skip('clone com histórico indisponível')
    const s = await captureSnapshot(h.dir)
    git(h.dir, 'checkout', '-q', '--detach', h.parent)
    assert.equal((await captureCandidate(s)).attribution, 'concurrent')
  })

  test('renome identificado pelo conteúdo; apagado e modificado com o status certo', async (t) => {
    const h = history(t)
    if (!h) return t.skip('clone com histórico indisponível')
    const s = await captureSnapshot(h.dir)
    mkdirSync(join(h.dir, 'movido'), { recursive: true })
    renameSync(join(h.dir, 'package.json'), join(h.dir, 'movido', 'package.json'))
    unlinkSync(join(h.dir, 'README.md'))
    writeFileSync(join(h.dir, 'tsconfig.json'), readFileSync(join(h.dir, 'tsconfig.json'), 'utf8') + '\n')
    const c = await captureCandidate(s)
    assert.deepEqual(c.files.map((f) => [f.path, f.status, f.from]), [
      ['README.md', 'deleted', undefined], ['movido/package.json', 'renamed', 'package.json'], ['tsconfig.json', 'modified', undefined]])
    assert.match(c.diff, /renomeado: package\.json → movido\/package\.json \(mesmo conteúdo\)/)
    assert.match(c.stat, /^R package\.json → movido\/package\.json$/m)
  })
})

test('parseRaw lê o formato -z do git', () => {
  const out = Buffer.from(':100644 100644 aaa 000 M\0src/a.ts\0:000000 100644 000 000 A\0b c.txt\0')
  assert.deepEqual(parseRaw(out).map((r) => [r.status, r.path, r.src]), [['M', 'src/a.ts', 'aaa'], ['A', 'b c.txt', '000']])
})
