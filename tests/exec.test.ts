// Caracteriza aspas e caminhos da execução de processos (src/main/exec.ts).
// Bugs conhecidos ficam como test(..., { todo: 'ID' }), escritos com o comportamento correto: hoje eles falham.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { localDir, resumeArgs, runCli, shq } from '../src/main/exec.ts'
import type { AgentDef, Connection } from '../src/shared/types.ts'

const local: Connection = { id: 'local', name: 'Este computador', kind: 'local' }

describe('shq', () => {
  test('envolve em aspas simples', () => {
    assert.equal(shq('abc'), `'abc'`)
    assert.equal(shq(''), `''`)
  })

  test(`aspas simples internas viram '\\'' e o resto fica literal`, () => {
    assert.equal(shq(`it's`), `'it'\\''s'`)
    assert.equal(shq('$HOME; rm -rf ~ `id` "x" & y | z'), `'$HOME; rm -rf ~ \`id\` "x" & y | z'`)
  })
})

describe('resumeArgs', () => {
  test('sem sessão não há argumentos', () => {
    for (const kind of ['claude', 'gemini', 'codex', 'acp', 'plain'] as const) assert.deepEqual(resumeArgs(kind, 'agy'), [])
  })

  test('claude e gemini usam --resume; codex usa o subcomando resume', () => {
    assert.deepEqual(resumeArgs('claude', 'claude', 's1'), ['--resume', 's1'])
    assert.deepEqual(resumeArgs('gemini', 'gemini', 's1'), ['--resume', 's1'])
    assert.deepEqual(resumeArgs('codex', 'codex', 's1'), ['resume', 's1'])
  })

  test('fora de claude, gemini e codex, só retoma quando o comando é o agy, com ou sem caminho e .exe', () => {
    for (const cmd of ['agy', 'AGY.EXE', 'C:\\Users\\x\\agy.exe', '/usr/local/bin/agy']) assert.deepEqual(resumeArgs('acp', cmd, 's1'), ['--conversation', 's1'], cmd)
    for (const cmd of ['agyx', 'outro-acp', 'C:\\agy\\outro.exe']) assert.deepEqual(resumeArgs('acp', cmd, 's1'), [], cmd)
    // A regra olha o comando, não o tipo: um agente plain que chama o agy também retoma.
    assert.deepEqual(resumeArgs('plain', 'agy', 's1'), ['--conversation', 's1'])
    assert.deepEqual(resumeArgs('plain', 'outro', 's1'), [])
  })
})

describe('localDir', () => {
  test('~ e ~/ no começo viram a pasta do usuário', () => {
    assert.equal(localDir('~'), homedir())
    assert.equal(localDir('~/x'), `${homedir()}/x`)
    assert.equal(localDir('~/Volitt/conversas/abc'), `${homedir()}/Volitt/conversas/abc`)
  })

  test('~ fora do começo ou seguido de nome fica como está', () => {
    for (const p of ['', 'C:/a/~/b', '~user/x', 'x~/y']) assert.equal(localDir(p), p)
  })

  test('~\\ no começo também vira a pasta do usuário', () => {
    assert.equal(localDir('~\\x'), `${homedir()}\\x`)
  })
})

describe('runCli com .cmd numa pasta com espaço', { skip: process.platform !== 'win32' && 'só no Windows' }, () => {
  /** .cmd falso que imprime em JSON os argumentos que recebeu, numa pasta temporária com espaço no nome (ou na subpasta sub dela). */
  const fakeCmd = (t: { after: (fn: () => void) => void }, sub = '') => {
    const base = mkdtempSync(join(tmpdir(), 'volitt exe01 '))
    t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }))
    const dir = join(base, sub)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'args.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n')
    const cmd = join(dir, 'fake.cmd')
    writeFileSync(cmd, `@"${process.execPath}" "%~dp0args.js" %*\r\n`)
    return cmd
  }

  test('controle: chamado com as aspas certas, o .cmd falso recebe a&echo X literal', (t) => {
    const cmd = fakeCmd(t)
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${cmd}" "a&echo X""`], { windowsVerbatimArguments: true, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), ['a&echo X'])
  })

  test('runCli entrega a&echo X literal ao .cmd e não executa nada a mais', async (t) => {
    const cmd = fakeCmd(t)
    const r = await runCli(local, { id: 'fake', name: 'Fake', kind: 'plain', command: cmd, args: [] }, ['a&echo X'], 20000)
    assert.doesNotMatch(r.stdout, /^X\r?$/m, 'o "echo X" injetado foi executado')
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), ['a&echo X'])
  })

  test('aspas, %VAR%, \\ no fim e argumento vazio também chegam literais; quebra de linha é recusada', async (t) => {
    const cmd = fakeCmd(t)
    const fake: AgentDef = { id: 'fake', name: 'Fake', kind: 'plain', command: cmd, args: [] }
    const args = ['a"&echo X&"', '%PATH%', '100%', 'C:\\dir\\', 'model_reasoning_effort="low"', 'https://x.test/?a=1&b=%7B', '']
    const r = await runCli(local, fake, args, 20000)
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), args)
    const nl = await runCli(local, fake, ['a\r\necho X'], 20000)
    assert.notEqual(nl.code, 0)
    assert.doesNotMatch(nl.stdout, /X/)
  })

  test('%VAR% no caminho do .cmd não é expandido: roda o arquivo certo', async (t) => {
    const cmd = fakeCmd(t, 'pasta %VOLITT_TESTE_X%')
    // Se o cmd expandir %VOLITT_TESTE_X%, cai na pasta vizinha "pasta desvio", cujo .cmd imprime DESVIO.
    const decoy = join(dirname(dirname(cmd)), 'pasta desvio')
    mkdirSync(decoy)
    writeFileSync(join(decoy, 'fake.cmd'), '@echo DESVIO\r\n')
    const prev = process.env.VOLITT_TESTE_X
    process.env.VOLITT_TESTE_X = 'desvio'
    t.after(() => { if (prev === undefined) delete process.env.VOLITT_TESTE_X; else process.env.VOLITT_TESTE_X = prev })
    const r = await runCli(local, { id: 'fake', name: 'Fake', kind: 'plain', command: cmd, args: [] }, ['a'], 20000)
    assert.doesNotMatch(r.stdout, /DESVIO/, 'o cmd expandiu %VOLITT_TESTE_X% e rodou outro .cmd')
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), ['a'])
  })
})
