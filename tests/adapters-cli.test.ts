// Caracteriza o que cada tipo de CLI oferece (capabilitiesFor) e os argumentos montados para ele (buildArgs).
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { buildArgs, capabilitiesFor } from '../src/main/adapters.ts'
import type { AdapterKind } from '../src/shared/types.ts'

describe('capabilitiesFor', () => {
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id)
  const summary = (kind: AdapterKind) => {
    const c = capabilitiesFor(kind)
    return { models: ids(c.models), efforts: ids(c.efforts), modes: ids(c.modes), effortUnavailable: c.effortUnavailable, resume: c.resume, quota: c.quota, permissions: c.permissions }
  }

  test('claude: aliases de modelo, esforços até max, cinco modos de permissão, cota e permissões', () => {
    assert.deepEqual(summary('claude'), {
      models: ['', 'fable', 'opus', 'sonnet', 'haiku'], efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
      modes: ['', 'acceptEdits', 'auto', 'plan', 'bypassPermissions'], effortUnavailable: undefined, resume: true, quota: true, permissions: true
    })
    assert.deepEqual(capabilitiesFor('claude').models.map((m) => m.label), ['Padrão do provedor', 'Fable 5.2', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'])
  })

  test('codex: modelo do provedor, esforços até max e sandbox como modo', () => {
    assert.deepEqual(summary('codex'), {
      models: [''], efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'],
      modes: ['', 'read-only', 'workspace-write', 'danger-full-access'], effortUnavailable: undefined, resume: true, quota: false, permissions: false
    })
  })

  test('gemini: dois modelos, sem esforço e modos de aprovação', () => {
    assert.deepEqual(summary('gemini'), {
      models: ['', 'gemini-2.5-pro', 'gemini-2.5-flash'], efforts: [''], modes: ['', 'auto_edit', 'yolo'],
      effortUnavailable: 'Indisponível no Gemini CLI', resume: true, quota: false, permissions: false
    })
  })

  test('acp: tudo vem do agente; retoma sessão e pede permissão', () => {
    assert.deepEqual(summary('acp'), {
      models: [''], efforts: [''], modes: [''], effortUnavailable: 'Indisponível via ACP', resume: true, quota: false, permissions: true
    })
  })

  test('plain: nada além do padrão', () => {
    assert.deepEqual(summary('plain'), {
      models: [''], efforts: [''], modes: [''], effortUnavailable: 'Indisponível', resume: false, quota: false, permissions: false
    })
  })
})

describe('buildArgs', () => {
  const CLAUDE = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio']

  test('claude: base fixa; modelo, esforço, modo e sessão no fim, nessa ordem', () => {
    assert.deepEqual(buildArgs('claude', [], {}), CLAUDE)
    assert.deepEqual(buildArgs('claude', [], { model: 'opus', effort: 'max', mode: 'acceptEdits', sessionId: '76de798c-579c' }),
      [...CLAUDE, '--model', 'opus', '--effort', 'max', '--permission-mode', 'acceptEdits', '--resume', '76de798c-579c'])
  })

  test('codex: exec, resume com a sessão, esforço e sandbox por -c, e o texto por stdin (-)', () => {
    assert.deepEqual(buildArgs('codex', [], {}), ['exec', '--json', '--skip-git-repo-check', '-'])
    assert.deepEqual(buildArgs('codex', [], { model: 'gpt-6-sol', effort: 'xhigh', mode: 'workspace-write', sessionId: '01a23e0c' }),
      ['exec', 'resume', '01a23e0c', '--json', '--skip-git-repo-check', '-m', 'gpt-6-sol', '-c', 'model_reasoning_effort="xhigh"', '-c', 'sandbox_mode="workspace-write"', '-'])
  })

  test('gemini: stream-json, modelo, modo de aprovação e sessão; esforço é ignorado', () => {
    assert.deepEqual(buildArgs('gemini', [], {}), ['--output-format', 'stream-json'])
    assert.deepEqual(buildArgs('gemini', [], { model: 'gemini-2.5-pro', effort: 'high', mode: 'yolo', sessionId: 'g1' }),
      ['--output-format', 'stream-json', '-m', 'gemini-2.5-pro', '--approval-mode', 'yolo', '--resume', 'g1'])
  })

  test('acp e plain: só os argumentos fixos do agente', () => {
    const all = { model: 'm', effort: 'high', mode: 'x', sessionId: 's' }
    assert.deepEqual(buildArgs('acp', ['acp'], all), ['acp'])
    assert.deepEqual(buildArgs('plain', ['--quiet'], all), ['--quiet'])
  })

  test('argumentos fixos do agente vêm antes e não são alterados', () => {
    const base = ['--debug']
    assert.deepEqual(buildArgs('claude', base, { model: 'opus' }), ['--debug', ...CLAUDE, '--model', 'opus'])
    assert.deepEqual(base, ['--debug'])
  })

  test('valor vazio não gera flag', () => {
    assert.deepEqual(buildArgs('claude', [], { model: '', effort: '', mode: '', sessionId: '' }), CLAUDE)
  })

  test('valor perigoso em qualquer campo é recusado, em todos os tipos', () => {
    for (const kind of ['claude', 'codex', 'gemini', 'acp', 'plain'] as const) {
      for (const field of ['model', 'effort', 'mode', 'sessionId'] as const) {
        for (const bad of ['-x', 'a;b', 'a&b', '$(id)', 'a\nb']) {
          assert.throws(() => buildArgs(kind, [], { [field]: bad }), /Valor inválido/, `${kind}.${field} = ${JSON.stringify(bad)}`)
        }
      }
    }
  })
})
