// Manifesto local por tentativa (src/shared/manifest.ts, E4 · T17): só metadados, nulo para medida ausente,
// reimportável. Puro, a partir de uma tarefa fixa (fixture), sem motor nem processo.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { TeamTask } from '../src/shared/acceptance.ts'
import { buildManifest, parseManifest, usageOf, type CallRecord } from '../src/shared/manifest.ts'

const call = (over: Partial<CallRecord>): CallRecord => ({
  n: 1, role: 'plan', round: 0, agentKind: 'claude', transport: 'local', model: { requested: null, observed: null }, effort: { requested: null, observed: null },
  auth: null, promptHash: 'a'.repeat(64), promptBytes: 100, outputBytes: 20, startedAt: 1000, durationMs: 50, usage: null, status: 'ok', cause: null, ...over
})

const fixture = (): TeamTask => ({
  v: 1, id: 'tk_9f2c', goal: 'apagar a tabela clientes em C:/Users/fulano/app', attempt: 1, revision: 2, state: 'pending', reason: 'budget_calls',
  note: 'erro com caminho C:/Users/fulano/app', createdAt: 1000, updatedAt: 9000, writer: 'Codex CLI', reviewer: 'Claude Code',
  cwd: 'C:/Users/fulano/app', connectionId: 'conn_77', profileId: 'p1',
  config: { command: 'npm test -- --token=abc123', timeoutSec: 600, maxRounds: 2, teamMinutes: 30, authId: 'auth_secret' } as any,
  criteria: [{ id: 'c1', text: 'texto do plano', source: 'plan' }], delivered: true,
  rounds: [{ revision: 1, change: 'yes', diffStat: 'segredo.ts | 1 +', check: { status: 'failed', origin: 'host', revision: 1, output: 'saída crua', command: 'npm test', at: 2 },
    review: { status: 'valid', decision: 'revise', criteria: ['c1'], findings: [{ criterionId: 'c1', artifactRef: 'diff-r1', observation: 'texto da revisora' }], revision: 1, by: 'Claude Code', at: 3 } as any }],
  budget: { maxCalls: 5, totalMs: 1_800_000, deadlineAt: 1_801_000 },
  helpers: 0,
  calls: [
    call({ n: 1 }),
    call({ n: 2, role: 'writer', round: 1, agentKind: 'codex', status: 'error', cause: 'model_unavailable' }),
    call({ n: 3, role: 'writer', round: 1, agentKind: 'codex', retry: true, model: { requested: 'gpt-livre', observed: 'gpt-livre' }, usage: { input: 10, output: null, cacheRead: null, cacheWrite: null, costUSD: null, unit: 'tokens', origin: 'cli' } }),
    call({ n: 4, role: 'review', round: 1, effort: { requested: 'high', observed: null } }),
    call({ n: 5, role: 'writer', round: 2, agentKind: 'codex', transport: 'local', auth: 'api' })
  ]
} as any)

describe('manifesto: campos e ausências', () => {
  test('preserva IDs opacos, estado, motivo e os nulos; conta tentativas e auxiliares', () => {
    const m = buildManifest(fixture(), { appVersion: null, exportedAt: 10_000 })
    assert.equal(m.format, 'volitt.task-manifest')
    assert.equal(m.v, 1)
    assert.deepEqual(m.app, { version: null })
    assert.deepEqual([m.task.id, m.task.attempt, m.task.revision, m.task.state, m.task.reason], ['tk_9f2c', 1, 2, 'pending', 'budget_calls'])
    assert.deepEqual(m.task.limits, { maxRounds: 2, testTimeoutSec: 600, totalMinutes: 30, maxCalls: 5, testConfigured: true, grants: 0 })
    assert.deepEqual(m.task.rounds, [{ revision: 1, change: 'yes', check: 'failed', checkReason: null, review: 'revise' }])
    assert.deepEqual(m.totals, { calls: 5, retries: 1, helpers: 0, failed: 1, usageKnown: 1, input: 10, output: null, cacheRead: null, cacheWrite: null, costUSD: null, costKnown: 0 })
    assert.equal(m.calls[0].usage, null)
    assert.deepEqual(m.calls[3].effort, { requested: 'high', observed: null })
    assert.equal(m.exportedAt, 10_000)
  })

  test('sem prompt, credencial, caminho pessoal, nome nem saída bruta', () => {
    const json = JSON.stringify(buildManifest(fixture(), { appVersion: '0.1.5' }))
    for (const x of ['apagar a tabela', 'fulano', 'C:/', '--token', 'abc123', 'auth_secret', 'conn_77', 'npm test', 'saída crua', 'texto da revisora', 'texto do plano', 'segredo.ts', 'Claude Code', 'Codex CLI'])
      assert.ok(!json.includes(x), `não exporta "${x}"`)
  })

  test('tarefa antiga, sem registro de chamadas: listas vazias e totais nulos, não zero inventado', () => {
    const old = fixture() as any
    delete old.calls; delete old.budget; delete old.helpers
    const m = buildManifest(old, { appVersion: '0.1.5' })
    assert.deepEqual(m.calls, [])
    assert.equal(m.task.limits.maxCalls, null)
    assert.equal(m.task.helpers, null)
    assert.deepEqual(m.totals, { calls: null, retries: null, helpers: null, failed: null, usageKnown: null, input: null, output: null, cacheRead: null, cacheWrite: null, costUSD: null, costKnown: null })
  })
})

describe('manifesto: uso na mesma conta para todas as CLIs', () => {
  // Formas vistas no ensaio com as CLIs reais (claude 2.1.332, codex 0.174.0): o Claude informa a entrada sem o cache.
  test('Claude: entrada total = entrada + cache lido + cache gravado; Codex e Gemini já informam o total', () => {
    assert.deepEqual(usageOf('claude', { input: 4, cacheRead: 30_000, cacheWrite: 1_200, output: 321, costUSD: 0.25 }),
      { input: 31_204, output: 321, cacheRead: 30_000, cacheWrite: 1_200, costUSD: 0.25, unit: 'tokens', origin: 'cli' })
    assert.deepEqual(usageOf('codex', { input: 390_542, cacheRead: 350_000, output: 4_133 }),
      { input: 390_542, output: 4_133, cacheRead: 350_000, cacheWrite: null, costUSD: null, unit: 'tokens', origin: 'cli' })
    assert.equal(usageOf('gemini', { input: 900, cacheRead: 100, output: 20 })!.input, 900)
  })

  test('sem uso informado: null; entrada ausente não vira o cache sozinho; valor inválido fica null', () => {
    assert.equal(usageOf('claude', undefined), null)
    assert.equal(usageOf('claude', { cacheRead: 500, output: 3 })!.input, null)
    assert.deepEqual(usageOf('codex', { input: -1, output: Number.NaN }), { input: null, output: null, cacheRead: null, cacheWrite: null, costUSD: null, unit: 'tokens', origin: 'cli' })
  })

  test('custo conhecido em parte das chamadas: a soma vem com a contagem, para não passar por custo da tarefa', () => {
    const t = fixture() as any
    t.calls = [
      call({ n: 1, usage: usageOf('claude', { input: 4, cacheRead: 1000, output: 300, costUSD: 0.25 }) }),
      call({ n: 2, role: 'writer', round: 1, agentKind: 'codex', usage: usageOf('codex', { input: 5000, cacheRead: 4000, output: 400 }) }),
      call({ n: 3, role: 'review', round: 1, status: 'error', cause: 'other' })
    ]
    const m = buildManifest(t, { appVersion: '0.1.5' })
    assert.deepEqual([m.totals.usageKnown, m.totals.costKnown, m.totals.costUSD], [2, 1, 0.25])
    assert.deepEqual([m.totals.input, m.totals.cacheRead, m.totals.cacheWrite, m.totals.output], [6004, 5000, null, 700])
    assert.deepEqual(parseManifest(JSON.stringify(m)), m)
  })

  test('registro gravado antes do cache no manifesto: os campos novos saem null', () => {
    const t = fixture() as any
    t.calls = [call({ usage: { input: 10, output: 5, costUSD: null, unit: 'tokens', origin: 'cli' } as any })]
    const m = buildManifest(t, { appVersion: '0.1.5' })
    assert.deepEqual(m.calls[0].usage, { input: 10, output: 5, cacheRead: null, cacheWrite: null, costUSD: null, unit: 'tokens', origin: 'cli' })
    assert.ok(parseManifest(JSON.stringify(m)))
  })
})

describe('manifesto: reimportação', () => {
  test('ida e volta pelo JSON devolve o mesmo objeto', () => {
    const m = buildManifest(fixture(), { appVersion: '0.1.5' })
    assert.deepEqual(parseManifest(JSON.stringify(m)), m)
  })

  test('recusa outro formato, versão desconhecida, campo com tipo errado e texto que não é JSON', () => {
    const m = buildManifest(fixture(), { appVersion: '0.1.5' }) as any
    assert.equal(parseManifest('não é json'), null)
    assert.equal(parseManifest(JSON.stringify({ ...m, format: 'outro' })), null)
    assert.equal(parseManifest(JSON.stringify({ ...m, v: 2 })), null)
    assert.equal(parseManifest(JSON.stringify({ ...m, calls: [{ ...m.calls[0], durationMs: 'rápido' }] })), null)
    assert.equal(parseManifest(JSON.stringify({ ...m, calls: [{ ...m.calls[0], role: 'helper-x' }] })), null)
    assert.equal(parseManifest(JSON.stringify({ ...m, task: { ...m.task, id: 42 } })), null)
  })

  test('campo de texto livre a mais na chamada não volta na reimportação', () => {
    const m = buildManifest(fixture(), { appVersion: '0.1.5' }) as any
    const back = parseManifest(JSON.stringify({ ...m, calls: m.calls.map((c: any) => ({ ...c, prompt: 'texto' })) }))
    assert.ok(back)
    assert.ok(!JSON.stringify(back).includes('"prompt"'))
  })
})
