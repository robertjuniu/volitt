// Testa os parsers com saídas reais dos CLIs (capturadas no Windows) e a montagem de argumentos.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildArgs, classifyError, createParser, modelLabel, parseVariantModels, safeToken } from '../src/main/adapters.ts'

const run = (kind: any, file: string) => {
  const p = createParser(kind)
  return readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split('\n').flatMap((l) => p(l))
}

test('adapters', () => {
  // Claude: sessão, assinatura, texto em streaming, janelas de cota e uso da execução.
  const c = run('claude', 'claude-real.jsonl')
  const s = c.find((e) => e.t === 'session') as any
  assert.equal(s.plan, 'subscription')
  assert.equal(s.model, 'claude-haiku-5-5')
  assert.equal(c.filter((e) => e.t === 'text').map((e: any) => e.delta).join(''), 'ok')
  const w = c.find((e) => e.t === 'usage' && e.windows) as any
  assert.deepEqual(w.windows.map((x: any) => [x.id, x.utilization]), [['five_hour', 0.02], ['seven_day', 0.71]])
  assert.ok(w.windows[0].resetsAt > Date.UTC(2026, 0, 1))
  const run1 = c.find((e) => e.t === 'usage' && e.run) as any
  assert.equal(run1.run.output, 4)
  assert.ok(!c.some((e) => e.t === 'error'))

  // Claude: pedido de permissão vindo do protocolo de controle.
  const perm = createParser('claude')('{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"a.txt","content":"oi"}}}')
  assert.deepEqual([perm[0].t, (perm[0] as any).requestId, (perm[0] as any).title], ['permission', 'r1', 'Write · a.txt'])

  // Codex: sessão e erro de modelo indisponível vindo da conta.
  const x = run('codex', 'codex-real.jsonl')
  assert.equal((x[0] as any).sessionId, '01a23e0c-3542-7a41-b29b-17ebe8f52cb1')
  const err = x.find((e) => e.t === 'error') as any
  assert.match(err.message, /not supported when using Codex with a ChatGPT account/)

  // Argumentos: o texto nunca vai na linha de comando; valores perigosos são recusados.
  assert.deepEqual(buildArgs('claude', [], { model: 'opus', effort: 'high', sessionId: 'abc' }).slice(-6), ['--model', 'opus', '--effort', 'high', '--resume', 'abc'])
  assert.deepEqual(buildArgs('codex', [], { sessionId: 't1', effort: 'low' }), ['exec', 'resume', 't1', '--json', '--skip-git-repo-check', '-c', 'model_reasoning_effort="low"', '-'])
  assert.throws(() => safeToken('x; rm -rf /'))
  assert.throws(() => safeToken('--dangerously-skip-permissions'))
  assert.equal(classifyError('Please run /login'), 'auth')
  assert.equal(classifyError('You have hit your usage limit'), 'quota')
})

test('modelos', () => {
  // Nomes de modelo com versão e variantes de esforço do Antigravity.
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(modelLabel('opus'), 'Opus 5.5')
  assert.equal(modelLabel('gpt-6.2-sol'), 'GPT-6.2 Sol')
  assert.equal(modelLabel('gemini-2.5-pro'), 'Gemini 2.5 Pro')
  const v = parseVariantModels('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator-neon\tOrchestrator (Neon)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n')
  assert.deepEqual(v.models.map((m) => m.label), ['Gemini 4 Neon', 'Orchestrator (Neon)', 'Claude Opus 5.5'])
  assert.deepEqual(v.efforts['gemini-4-neon'], ['low', 'high'])
  assert.equal(v.efforts['gemini-pro-orchestrator-neon'], undefined)
})

test('imagens', () => {
  // Imagens em resultado de ferramenta do Claude.
  const p = createParser('claude')
  const ev = p(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'print' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] }] } }))
  const t = ev.find((e) => e.t === 'tool') as any
  assert.deepEqual(t.images, ['data:image/png;base64,iVBORw0KGgo='])
  assert.equal(t.output, 'print')
})

test('cota antigravity', async () => {
  // Cota do Antigravity.
  const { parseAgyUsage } = await import('../src/main/adapters.ts')
  const w = parseAgyUsage(JSON.stringify({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.68, reset_time: '2026-12-08T19:30:30Z' }] },
    { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } }))
  assert.equal(w.length, 2)
  assert.equal(w[0].label, 'Gemini · semana')
  assert.ok(Math.abs((w[0].utilization ?? 0) - 0.32) < 1e-9)
  assert.equal(w[1].utilization, 0)
  assert.equal(w[1].resetsAt, undefined)
})

test('skills', async () => {
  const { parseSkillMd } = await import('../src/main/skills.ts')
  const m = parseSkillMd('---\nname: humanizer\ndescription: |\n  Rewrite AI text.\n  Keep meaning.\nlicense: MIT\n---\n# x')
  assert.equal(m.name, 'humanizer')
  assert.equal(m.description, 'Rewrite AI text. Keep meaning.')
  assert.equal(parseSkillMd('---\nname: "a"\ndescription: Faz b\n---').description, 'Faz b')
})

test('contexto', () => {
  // Janela de contexto do Claude: tokens da última chamada e o tamanho vindo de modelUsage.
  const r = (run('claude', 'claude-real.jsonl').find((e) => e.t === 'usage' && e.run) as any).run
  assert.equal(r.contextWindow, 1000000)
  assert.ok(r.context > 40000 && r.context < 50000, `contexto ${r.context}`)
})

test('protobuf', async () => {
  // Protobuf sem esquema (conversas do app Antigravity): acha os textos pelos números dos campos.
  const { pbStrings } = await import('../src/main/protobuf.ts')
  const varint = (v: number) => (v < 128 ? [v] : [(v & 127) | 128, v >> 7])
  const field = (n: number, body: Buffer) => Buffer.concat([Buffer.from([...varint((n << 3) | 2), ...varint(body.length)]), body])
  const msg = Buffer.concat([Buffer.from([8, 14]), field(19, Buffer.concat([field(2, Buffer.from('Olá, Antigravity')), Buffer.from([24, 1])]))])
  assert.equal(pbStrings(new Uint8Array(msg))?.find(([p]) => p === '.19.2')?.[1], 'Olá, Antigravity')
})
