// Aba Atividade (src/renderer/src/activity-feed.ts): tipos de ação, resumo e grupos por resposta.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { activityFeed, classify, summarize, type Row } from '../src/renderer/src/activity-feed.ts'

describe('classify', () => {
  test('títulos do Claude, Codex e Antigravity', () => {
    assert.deepEqual(classify('Bash · npm test'), { kind: 'cmd', label: 'npm test' })
    assert.deepEqual(classify('Read · C:\\x\\src\\engine.ts'), { kind: 'file', label: 'engine.ts' })
    assert.deepEqual(classify('Comando · ls -la'), { kind: 'cmd', label: 'ls -la' })
    assert.deepEqual(classify('Grep · TODO'), { kind: 'search', label: 'TODO' })
    assert.deepEqual(classify('File /c:/Users/x/a/state.ts'), { kind: 'file', label: 'state.ts' })
    assert.deepEqual(classify('C:\\Users\\x\\Downloads\\App.tsx'), { kind: 'file', label: 'App.tsx' })
    assert.equal(classify('git status').kind, 'cmd')
    assert.equal(classify('Select-String -Path x').kind, 'cmd')
    assert.equal(classify('Run unit tests').kind, 'other')
  })
})

describe('summarize', () => {
  const r = (kind: Row['kind']): Row => ({ id: kind + Math.random(), ts: 0, kind, label: '' })
  test('conta por tipo, singular e plural, sem zeros', () => {
    assert.equal(summarize([r('cmd'), r('cmd'), r('file'), r('think'), r('think')]), '2 comandos · 1 arquivo · pensou 2×')
    assert.equal(summarize([r('search')]), '1 busca')
  })
})

describe('activityFeed', () => {
  const conv: any = {
    panes: [
      { agentId: 'agy', messages: [
        // As falas gravadas pelo app levam o agente do lado (44af300); a fixture também.
        { id: 'a1', from: 'agent', agent: 'Antigravity', ts: 10, status: 'done', parts: [
          { k: 'tool', id: 't1', title: 'git status', status: 'done' },
          { k: 'thinking', text: 'pensando' },
          { k: 'tool', id: 't2', title: 'File /c:/x/a.ts', status: 'error' },
          { k: 'text', text: 'pronto' }
        ] },
        { id: 'a2', from: 'agent', ts: 20, status: 'done', parts: [{ k: 'text', text: 'só texto' }] }
      ] },
      { agentId: 'claude', messages: [
        { id: 'p1', from: 'peer', agent: 'Claude CLI', ts: 15, peer: 'Antigravity', parts: [{ k: 'text', text: 'relatório' }] },
        { id: 'c1', from: 'app', ts: 16, parts: [{ k: 'check', title: 'Teste do projeto', ok: true, output: 'ok', durationMs: 1 }] }
      ] }
    ]
  }
  const agents: any = [{ id: 'agy', name: 'Antigravity' }, { id: 'claude', name: 'Claude CLI' }]
  const feed = activityFeed(conv, agents)
  test('uma resposta com ações vira um grupo; resposta só com texto não aparece', () => {
    const groups = feed.filter((e) => e.type === 'group')
    assert.equal(groups.length, 1)
    const g = groups[0] as any
    assert.equal(g.name, 'Antigravity'); assert.equal(g.rows.length, 3); assert.equal(g.failed, 1)
    assert.equal(g.summary, '1 comando · 1 arquivo · pensou 1×')
  })
  test('repasse e teste do projeto viram cartões, em ordem de horário', () => {
    assert.deepEqual(feed.map((e) => e.type === 'group' ? 'group' : e.title), ['group', 'Antigravity → Claude CLI', 'Teste do projeto'])
  })
})
