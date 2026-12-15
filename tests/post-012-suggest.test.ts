// POST-012 (auditoria pós-implementação): a sugestão de modelos só vai para o destino que a pessoa escolheu ao ver o
// texto, e esse destino tem de ser a CLI de um dos agentes do projeto, nesta máquina. Destino indisponível ou que falha:
// nenhuma outra CLI tenta no lugar. Projeto por SSH: nenhum envio. Cancelar antes de enviar: nenhuma chamada.
// Cobertura: processo principal real (suggestSetup, askCheap, suggestFolder, regra do canal IPC) com provedores
// simulados no lugar de resolver e rodar a CLI; nenhuma CLI real é encontrada nem executada, nenhum dado pessoal.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, test } from 'node:test'
import { askCheap, suggestFolder, suggestSetup, type CheapDeps } from '../src/main/exec.ts'
import { PAYLOADS } from '../src/main/ipc-guard.ts'
import { suggestDestinations } from '../src/shared/suggest.ts'

// Cadastro salvo: dois agentes do projeto (Claude e Codex), um Gemini instalado que o projeto não usa, uma conexão SSH.
const STATE = {
  agents: [
    { id: 'a-claude', name: 'Claude', kind: 'claude', command: 'claude' },
    { id: 'a-codex', name: 'Codex', kind: 'codex', command: 'codex' },
    { id: 'a-gemini', name: 'Gemini', kind: 'gemini', command: 'gemini' },
    { id: 'a-plain', name: 'Shell', kind: 'plain', command: 'bash' }
  ],
  connections: [{ id: 'local', name: 'Este computador', kind: 'local' }, { id: 'vps', name: 'VPS', kind: 'ssh', host: 'example.invalid' }]
}
const TEXT = 'Projeto: fixture\nPasta: C:/fixture\nInstruções: —\nPronto quando: —'

/** Provedores simulados: quem está "instalado", o que cada um responde, e cada chamada que chegou. */
let calls: { cmd: string; args: string[]; stdin: string | null }[] = []
function sim(installed: string[], answers: Record<string, string | null> = {}): CheapDeps {
  return {
    resolve: async (cmd) => installed.includes(cmd) ? `C:/sim/${cmd}.exe` : null,
    run: async (path, args, stdin) => {
      const cmd = path.replace(/^.*\/|\.exe$/g, '')
      calls.push({ cmd, args, stdin })
      const out = cmd in answers ? answers[cmd] : '{"a":{"model":"m"},"b":{"model":"m"},"porque":"ok"}'
      // O codex devolve pelo arquivo do -o.
      const o = args.indexOf('-o')
      if (o >= 0 && out !== null) writeFileSync(args[o + 1], out)
      return out === null ? null : cmd === 'codex' ? '' : out
    }
  }
}
beforeEach(() => { calls = []; delete process.env.VOLITT_CHEAP })
const req = (to: string, o: Partial<{ agentIds: string[]; connectionId: string; text: string }> = {}) =>
  ({ text: TEXT, to, agentIds: ['a-codex', 'a-claude'], connectionId: 'local', ...o })

describe('POST-012 · só o destino escolhido recebe o texto', () => {
  test('controle: destino escolhido (Codex) responde: uma chamada, só para ele, com o texto que a pessoa viu', async () => {
    const r = await suggestSetup(req('codex'), STATE, sim(['claude', 'codex', 'gemini']))
    assert.equal(r.ok, true)
    assert.deepEqual(calls.map((c) => c.cmd), ['codex'])
    assert.ok(calls[0].stdin?.endsWith(TEXT), 'o texto vai inteiro, sem corte')
  })

  test('destino escolhido não está instalado: nenhuma chamada (o Claude instalado não entra no lugar)', async () => {
    const r = await suggestSetup(req('codex'), STATE, sim(['claude', 'gemini']))
    assert.deepEqual(r, { ok: false, reason: 'unavailable', to: 'codex' })
    assert.deepEqual(calls, [])
  })

  test('destino escolhido falha: só a chamada a ele; nenhuma outra CLI tenta', async () => {
    const r = await suggestSetup(req('codex'), STATE, sim(['claude', 'codex', 'gemini'], { codex: null }))
    assert.deepEqual(r, { ok: false, reason: 'unavailable', to: 'codex' })
    assert.deepEqual(calls.map((c) => c.cmd), ['codex'])
  })

  test('destino fora dos agentes do projeto (Gemini instalado, mas o projeto usa Claude e Codex): recusado sem chamada', async () => {
    const r = await suggestSetup(req('gemini'), STATE, sim(['claude', 'codex', 'gemini']))
    assert.deepEqual(r, { ok: false, reason: 'not_allowed', to: 'gemini' })
    assert.deepEqual(calls, [])
  })

  test('projeto por SSH: nenhum envio a uma CLI desta máquina, e a pasta não é lida', async () => {
    const r = await suggestSetup(req('codex', { connectionId: 'vps' }), STATE, sim(['claude', 'codex', 'gemini']))
    assert.deepEqual(r, { ok: false, reason: 'remote' })
    assert.deepEqual(calls, [])
    assert.deepEqual(suggestFolder('C:/', 'vps', STATE), { text: '', names: 0, readme: null })
  })

  test('pedido malformado ou no formato antigo (texto, pasta): recusado sem chamada', async () => {
    const deps = sim(['claude', 'codex', 'gemini'])
    assert.deepEqual(await suggestSetup(TEXT, STATE, deps), { ok: false, reason: 'invalid' })
    assert.deepEqual(await suggestSetup(req('codex', { text: 'x'.repeat(8001) }), STATE, deps), { ok: false, reason: 'invalid' })
    assert.deepEqual(calls, [])
    // O canal IPC também recusa o formato antigo e um destino fora da lista.
    assert.equal(PAYLOADS['agent:suggest']([TEXT, 'C:/fixture']), false)
    assert.equal(PAYLOADS['agent:suggest']([req('ollama')]), false)
    assert.equal(PAYLOADS['agent:suggest']([req('codex')]), true)
  })

  test('askCheap sem nenhum auxiliar permitido não chama nada (antes, sem lista, tentava todas)', async () => {
    assert.equal(await askCheap('P', TEXT, 100, [], sim(['claude', 'codex', 'gemini'])), null)
    assert.deepEqual(calls, [])
  })
})

describe('POST-012 · prévia e cancelamento', () => {
  test('a prévia só lê a pasta local (nomes e começo do README), sem nenhuma chamada; cancelar depois dela: zero chamadas', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-p012-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'README.md'), '# Fixture\nTexto de exemplo.')
    writeFileSync(join(dir, 'index.js'), '')
    const f = suggestFolder(dir, 'local', STATE)
    assert.equal(f.names, 2)
    assert.equal(f.readme, 'README.md')
    assert.match(f.text, /Arquivos na raiz: (README\.md, index\.js|index\.js, README\.md)/)
    assert.match(f.text, /Início do README\.md:\n# Fixture/)
    // Cancelar = a tela fecha a prévia e não chama suggestSetup.
    assert.deepEqual(calls, [])
  })

  test('mesmo predicado na tela e no main: destinos na ordem dos agentes; SSH e agente sem CLI ficam sem destino', async () => {
    assert.deepEqual(suggestDestinations(STATE, { agentIds: ['a-codex', 'a-claude'], connectionId: 'local' }), [
      { to: 'codex', agentId: 'a-codex', name: 'Codex' }, { to: 'claude', agentId: 'a-claude', name: 'Claude' }])
    assert.equal(suggestDestinations(STATE, { agentIds: ['a-codex'], connectionId: 'vps' }), 'remote')
    assert.deepEqual(suggestDestinations(STATE, { agentIds: ['a-plain', 'a-plain'], connectionId: 'local' }), [])
    // O que a tela não oferece, o main recusa.
    const r = await suggestSetup(req('claude', { agentIds: ['a-plain', 'a-plain'] }), STATE, sim(['claude']))
    assert.deepEqual([r.ok, calls.length], [false, 0])
  })
})
