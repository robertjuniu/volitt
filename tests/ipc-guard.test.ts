// Fronteira do IPC (E3 · T11/T14): contrato dos canais com remetentes sintéticos. Nenhum Electron aqui: o teste usa
// a mesma função que o processo principal chama antes de qualquer efeito, e lê os canais registrados no código-fonte.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { guard, isAgentDef, isConnection, isRunRequest, isStoreData, PAYLOADS, trustedSender, type SenderInfo } from '../src/main/ipc-guard.ts'
import { appOrigin } from '../src/shared/url-policy.ts'

const APP = appOrigin(undefined, 'file:///C:/fixtures/volitt/out/renderer/index.html')
const OK: SenderInfo = { mainWindow: true, mainFrame: true, url: 'file:///C:/fixtures/volitt/out/renderer/index.html' }
const LOCAL = { id: 'local', name: 'Este computador', kind: 'local' }
const SSH = { id: 'srv', name: 'Servidor', kind: 'ssh', host: 'build.example.test', port: 22, user: 'dev', auth: 'agent' }
const AGENT = { id: 'claude', name: 'Claude', kind: 'claude', command: 'claude', args: [] }
const STORE = { version: 1, settings: {}, connections: [LOCAL], agents: [AGENT], profiles: [], conversations: [] }
const src = (f: string) => readFileSync(join(import.meta.dirname, '..', f), 'utf8')

describe('remetente: janela principal, frame principal, página do app', () => {
  test('aceita só a combinação completa', () => {
    assert.equal(trustedSender(OK, APP), true)
    assert.equal(trustedSender({ ...OK, mainWindow: false }, APP), false, 'prévia ou outra janela')
    assert.equal(trustedSender({ ...OK, mainFrame: false }, APP), false, 'iframe')
    assert.equal(trustedSender({ ...OK, url: null }, APP), false, 'frame descartado')
    assert.equal(trustedSender({ ...OK, url: 'http://localhost:3000/' }, APP), false, 'janela levada para outra página')
    assert.equal(trustedSender({ ...OK, url: 'file:///C:/Users/x/Downloads/index.html' }, APP), false, 'outro arquivo local')
  })

  test('recusa antes da forma: remetente errado com payload válido continua recusado', () => {
    assert.deepEqual(guard('store:save', { ...OK, mainWindow: false }, [STORE], APP), { ok: false, reason: 'sender' })
    assert.deepEqual(guard('store:save', OK, [STORE], APP), { ok: true })
  })

  test('canal desconhecido é recusado, mesmo vindo do app', () => {
    assert.deepEqual(guard('shell:exec', OK, ['rm -rf /'], APP), { ok: false, reason: 'channel' })
    assert.deepEqual(guard('__proto__', OK, [], APP), { ok: false, reason: 'channel' })
    assert.deepEqual(guard('constructor', OK, [], APP), { ok: false, reason: 'channel' })
  })
})

describe('forma do que veio', () => {
  test('conexão local e SSH; dados antigos sem nome continuam valendo', () => {
    assert.equal(isConnection(LOCAL), true)
    assert.equal(isConnection({ id: 'local', kind: 'local' }), true)
    assert.equal(isConnection(SSH), true)
    assert.equal(isConnection({ ...SSH, port: 70000 }), false)
    assert.equal(isConnection({ ...SSH, host: '' }), false)
    assert.equal(isConnection({ ...SSH, auth: 'root' }), false)
    assert.equal(isConnection({ ...SSH, kind: 'telnet' }), false)
    assert.equal(isConnection({ ...LOCAL, id: { toString: () => 'x' } }), false)
  })

  test('agente: tipo conhecido e argumentos em texto', () => {
    assert.equal(isAgentDef(AGENT), true)
    assert.equal(isAgentDef({ ...AGENT, kind: 'outro' }), false)
    assert.equal(isAgentDef({ ...AGENT, args: ['ok', 1] }), false)
    assert.equal(isAgentDef({ ...AGENT, command: '  ' }), false)
  })

  test('pedido de execução', () => {
    const req = { runId: 'r1', paneKey: 'c1:0', connection: LOCAL, agent: AGENT, cwd: 'C:/fixtures/proj', prompt: 'oi' }
    assert.equal(isRunRequest(req), true)
    assert.equal(isRunRequest({ ...req, attachments: ['C:/fixtures/a.png'], ensureDir: true, mode: 'dontAsk' }), true)
    assert.equal(isRunRequest({ ...req, prompt: 12 }), false)
    assert.equal(isRunRequest({ ...req, attachments: 'C:/a' }), false)
    assert.equal(isRunRequest({ ...req, connection: { ...SSH, port: '22; rm' } }), false)
    // E4 · T19: prazo restante da tarefa (ms), inteiro positivo até 24 h.
    assert.equal(isRunRequest({ ...req, deadlineMs: 1_800_000 }), true)
    for (const d of [0, -1, 1.5, '60000', 24 * 3600 * 1000 + 1, Infinity]) assert.equal(isRunRequest({ ...req, deadlineMs: d }), false, String(d))
  })

  test('auxiliares (título e resumo): só os nomes de CLI conhecidos, e o manifesto exportado tem a forma do manifesto', () => {
    assert.deepEqual(guard('agent:summary', OK, ['texto', ['claude', 'gemini']], APP), { ok: true })
    assert.deepEqual(guard('agent:summary', OK, ['texto', []], APP), { ok: true })
    assert.deepEqual(guard('agent:title', OK, ['texto', ['codex']], APP), { ok: true })
    for (const k of [['claude; rm'], 'claude', [1], ['claude', 'outro']]) assert.deepEqual(guard('agent:summary', OK, ['texto', k], APP), { ok: false, reason: 'payload' }, JSON.stringify(k))
    assert.deepEqual(guard('task:saveManifest', OK, ['{"format":"outro"}', 'tk1'], APP), { ok: false, reason: 'payload' })
    assert.deepEqual(guard('task:saveManifest', OK, ['não é json', 'tk1'], APP), { ok: false, reason: 'payload' })
  })

  test('estado salvo é o objeto inteiro: pedaço ou outra coisa não sobrescreve o histórico', () => {
    assert.equal(isStoreData(STORE), true)
    for (const d of [null, [], 'texto', { settings: {} }, { ...STORE, conversations: {} }]) assert.equal(isStoreData(d), false, JSON.stringify(d))
    assert.deepEqual(guard('store:saveSync', OK, [{ settings: {} }], APP), { ok: false, reason: 'payload' })
  })

  test('canais com valores fora do tipo são recusados antes de chegar ao handler', () => {
    const bad: [string, unknown[]][] = [
      ['agent:permission', ['r', 'q', 'sim']], ['tray:closeToTray', ['true']], ['zoom:set', [Infinity]], ['theme:set', ['neon', 'dark']],
      ['lang:set', ['fr']], ['import:messages', ['outro', 'x']], ['clip:save', ['a.png', 'não é bytes']], ['ext:run', [LOCAL, AGENT, 'mcp list']],
      ['ssh:test', [LOCAL]], ['git:snapshot', ['  ']], ['secret:encrypt', [{ a: 1 }]], ['store:load', ['extra']]
    ]
    for (const [ch, args] of bad) assert.deepEqual(guard(ch, OK, args, APP), { ok: false, reason: 'payload' }, ch)
  })

  test('anexo colado tem limite de tamanho', () => {
    assert.deepEqual(guard('clip:save', OK, ['print.png', new Uint8Array(16)], APP), { ok: true })
    assert.deepEqual(guard('clip:save', OK, ['print.png', { byteLength: 1 }], APP), { ok: false, reason: 'payload' })
  })

  test('regra que lança erro conta como recusa', () => {
    const evil = { get kind() { throw new Error('x') } }
    assert.deepEqual(guard('agent:detect', OK, [evil, AGENT], APP), { ok: false, reason: 'payload' })
  })
})

describe('contrato entre preload, main e regras', () => {
  const main = src('src/main/index.ts')
  const preload = src('src/preload/index.ts')
  const registered = new Set([...main.matchAll(/\bhandle\('([^']+)'/g)].map((m) => m[1]))
  for (const m of main.matchAll(/ipcMain\.on\('([^']+)'/g)) registered.add(m[1])

  test('nenhum canal é registrado direto no ipcMain.handle (todos passam pela regra)', () => {
    assert.equal(/ipcMain\.handle\('/.test(main), false)
  })

  test('todo canal registrado tem regra e toda regra tem canal registrado', () => {
    assert.deepEqual([...registered].filter((c) => !PAYLOADS[c]).sort(), [])
    assert.deepEqual(Object.keys(PAYLOADS).filter((c) => !registered.has(c)).sort(), [])
  })

  test('todo canal que o preload chama existe no main', () => {
    const used = new Set([...preload.matchAll(/ipcRenderer\.(?:invoke|sendSync)\('([^']+)'/g)].map((m) => m[1]))
    assert.deepEqual([...used].filter((c) => !registered.has(c)).sort(), [])
  })
})
