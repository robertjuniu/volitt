// Caracteriza o engine da interface: protocolo da Equipe, contexto compartilhado, diff do git e aplicação de eventos.
// Bugs conhecidos ficam como test(..., { todo: 'ID' }), escritos com o comportamento correto: hoje eles falham.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, test } from 'node:test'
import { createParser } from '../src/main/adapters.ts'
import { collectDiff } from '../src/main/gitdiff.ts'
import {
  applyEvent, conversationText, extractBlock, formatHandoff, formatReport, formatTools, gitDiff, modelId, seenMarks, shareContext, sideText, stripBlocks
} from '../src/renderer/src/engine.ts'
import type { Msg } from '../src/renderer/src/state.ts'
import type { AgentEvent, RunResult } from '../src/shared/types.ts'
import { makeConv, makePane, makeProfile, makeState, msg } from './support/builders.ts'
import { mountEngine } from './support/engine-harness.ts'
import { callsTo, resetApi, respond } from './support/window.ts'

beforeEach(() => resetApi())

describe('extractBlock', () => {
  test('o último bloco da tag vence', () => {
    const t = 'antes\n```review\n{"decisao": "corrigir"}\n```\nmeio\n```review\n{"decisao": "aprovado"}\n```\nfim'
    assert.deepEqual(extractBlock(t, 'review'), { decisao: 'aprovado' })
  })

  test('JSON inválido dá null, mesmo com um bloco válido antes', () => {
    assert.equal(extractBlock('```handoff\n{objetivo: x}\n```', 'handoff'), null)
    assert.equal(extractBlock('```handoff\n{"objetivo": "x"}\n```\n```handoff\n{quebrado\n```', 'handoff'), null)
  })

  test('sem bloco da tag dá null', () => {
    assert.equal(extractBlock('só texto', 'report'), null)
    assert.equal(extractBlock('```json\n{"a": 1}\n```', 'report'), null)
  })
})

describe('stripBlocks', () => {
  test('remove handoff, report e review e mantém outros blocos de código', () => {
    const t = 'Feito.\n```report\n{"alteracoes": []}\n```\n```ts\nconst a = 1\n```'
    assert.equal(stripBlocks(t), 'Feito.\n\n```ts\nconst a = 1\n```')
  })

  test('bloco sem fechamento some até o fim do texto', () => {
    assert.equal(stripBlocks('Resposta\n```review\n{"decisao": "aprov'), 'Resposta')
  })
})

describe('formatHandoff e formatReport', () => {
  test('handoff: objetivo, instruções e critérios em seções', () => {
    assert.equal(formatHandoff({ objetivo: 'Somar', instrucoes: ['criar soma.ts', 'exportar soma'], criterios: ['teste passa'] }, []),
      'Objetivo: Somar\n\nInstruções:\n- criar soma.ts\n- exportar soma\n\nCritérios de conclusão:\n- teste passa')
  })

  test('handoff: correções da revisão entram no fim; listas vazias ou que não são listas somem', () => {
    assert.equal(formatHandoff({ objetivo: 'Somar', instrucoes: [], criterios: 'não é lista' }, ['tratar negativos']),
      'Objetivo: Somar\n\nCorreções pedidas na revisão:\n- tratar negativos')
  })

  test('handoff sem objetivo fica só com o rótulo', () => {
    assert.equal(formatHandoff({}, []), 'Objetivo: ')
  })

  test('report: só as seções com itens', () => {
    assert.equal(formatReport({ alteracoes: ['soma.ts: nova função'], testes: [], pendencias: ['docs'] }),
      'Alterações:\n- soma.ts: nova função\n\nPendências:\n- docs')
  })

  test('report vazio tem texto próprio', () => {
    assert.equal(formatReport({}), 'Sem detalhes no relatório.')
    assert.equal(formatReport({ alteracoes: 'texto solto' }), 'Sem detalhes no relatório.')
  })
})

describe('formatTools', () => {
  const HEADER = 'Ferramentas que a implementadora executou nesta rodada (capturadas pelo próprio app a partir do CLI, não resumidas):'

  test('sem ferramentas com título dá texto vazio', () => {
    assert.equal(formatTools([]), '')
    assert.equal(formatTools([{ title: '', status: 'done' }]), '')
  })

  test('error vira [falhou], done vira [ok], com a saída quando há', () => {
    assert.equal(formatTools([
      { title: 'Comando · npm test', status: 'error', output: 'Error: falhou' },
      { title: 'Write · soma.ts', status: 'done' }
    ]), `${HEADER}\n\n[falhou] Comando · npm test\nSaída:\nError: falhou\n\n[ok] Write · soma.ts`)
  })

  test('guarda só os últimos 1200 caracteres de cada saída', () => {
    const out = formatTools([{ title: 'Comando · build', status: 'done', output: '1'.repeat(300) + '2'.repeat(1200) }])
    assert.equal(out, `${HEADER}\n\n[ok] Comando · build\nSaída:\n${'2'.repeat(1200)}`)
  })

  test('corta em 8000 caracteres e avisa o que ficou de fora', () => {
    const tools = Array.from({ length: 10 }, (_, i) => ({ title: `Comando · passo ${i}`, status: 'done', output: String(i).repeat(1200) }))
    const out = formatTools(tools)
    const tail = '\n\n(… demais execuções omitidas)'
    assert.ok(out.endsWith(tail))
    assert.ok(out.length - tail.length <= 8000, `tamanho ${out.length}`)
    assert.equal(out.match(/\[ok\] Comando · passo \d/g)?.length, 6)
    assert.doesNotMatch(out, /passo 6/)
  })

  test('execução ainda em andamento não aparece como [ok]', () => {
    const out = formatTools([{ title: 'Comando · npm test', status: 'running' }])
    assert.doesNotMatch(out, /\[ok\] Comando · npm test/)
    assert.equal(out, `${HEADER}\n\n[sem resultado] Comando · npm test`)
  })
})

describe('modelId', () => {
  const s = makeState({ modelEfforts: {
    agy: { slug: true, map: { 'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'claude-opus-5-5': ['low', 'high'] } },
    codex: { slug: false, map: { 'gpt-6-sol': ['low', 'medium', 'high'] } }
  } })
  const cfg = (model: string, effort = '') => ({ agentId: 'x', model, effort, mode: '' })

  test('Antigravity: o esforço entra no ID do modelo', () => {
    assert.equal(modelId(s, 'agy', cfg('gemini-4-neon', 'high')), 'gemini-4-neon-high')
  })

  test('Antigravity: esforço fora da lista cai em medium ou, sem medium, no primeiro', () => {
    assert.equal(modelId(s, 'agy', cfg('gemini-4-neon', 'max')), 'gemini-4-neon-medium')
    assert.equal(modelId(s, 'agy', cfg('claude-opus-5-5')), 'claude-opus-5-5-low')
  })

  test('modelo sem variantes ou agente sem slug: o ID fica como está', () => {
    assert.equal(modelId(s, 'agy', cfg('gemini-9')), 'gemini-9')
    assert.equal(modelId(s, 'codex', cfg('gpt-6-sol', 'high')), 'gpt-6-sol')
    assert.equal(modelId(s, 'claude', cfg('opus', 'high')), 'opus')
  })

  test('sem modelo escolhido dá undefined', () => {
    assert.equal(modelId(s, 'agy', cfg('')), undefined)
    assert.equal(modelId(s, 'codex', cfg('')), undefined)
  })
})

describe('conversationText e sideText', () => {
  // As falas gravadas pelo app levam o agente do lado (44af300); as fixtures também.
  const A = { agent: 'Claude CLI' }, B = { agent: 'Codex' }
  const conv = makeConv({ panes: [
    makePane('claude', [msg('user', 'Oi A', 1, A), msg('agent', 'Olá do A', 3, A), msg('app', 'Aviso do app', 5), msg('agent', '', 6, A)]),
    makePane('codex', [msg('user', 'Oi B', 2, B), msg('peer', 'Tarefa da coordenadora', 4), msg('agent', '', 7, { ...B, parts: [
      { k: 'thinking', text: 'pensando' }, { k: 'text', text: 'Olá' }, { k: 'tool', id: 't', title: 'x', status: 'done' }, { k: 'text', text: 'do B' }
    ] })])
  ] })

  test('conversa inteira em ordem de tempo, só usuário e agentes com texto', () => {
    assert.equal(conversationText(makeState(), conv),
      'Usuário para Claude CLI: Oi A\n\nUsuário para Codex: Oi B\n\nClaude CLI: Olá do A\n\nCodex: Olá\n\ndo B')
  })

  test('agente removido: a fala gravada mantém o nome; a antiga, sem registro, fica com o rótulo neutro (item 4)', () => {
    const c = makeConv({ panes: [makePane('sumiu', [msg('agent', 'oi', 1)]), makePane('codex')] })
    assert.equal(conversationText(makeState(), c), 'Agente (autor não registrado): oi')
    const kept = makeConv({ panes: [makePane('sumiu', [msg('agent', 'oi', 1, { agent: 'Agente antigo' })]), makePane('codex')] })
    assert.equal(conversationText(makeState(), kept), 'Agente antigo: oi')
  })

  test('sideText: falas de um lado, com as 3 últimas literais e cortadas em 2500', () => {
    assert.deepEqual(sideText(makeState(), conv, 1), { name: 'Codex', all: 'Usuário: Oi B\n\nCodex: Olá\n\ndo B', recent: 'Usuário: Oi B\n\nCodex: Olá\n\ndo B' })
    const long = 'x'.repeat(3000)
    const c = makeConv({ panes: [makePane('claude', [msg('user', 'um', 1, A), msg('agent', 'dois', 2, A), msg('user', 'três', 3, A), msg('agent', long, 4, A)]), makePane('codex')] })
    const r = sideText(makeState(), c, 0)
    assert.equal(r.all.split('\n\n').length, 4)
    assert.equal(r.recent, `Claude CLI: dois\n\nUsuário: três\n\n${`Claude CLI: ${long}`.slice(0, 2500)}…`)
  })
})

describe('shareContext', () => {
  const PEER = 'Nesta conversa o usuário também fala com Claude CLI. O que foi dito lá desde a sua última resposta:'
  const A = { agent: 'Claude CLI' }
  const conv = (peerSeenAt?: number, over = {}) => makeConv({ panes: [
    makePane('claude', [msg('user', 'Pergunta para A', 10, A), msg('agent', 'Resposta de A', 20, A), msg('app', 'aviso', 25)]),
    makePane('codex', [msg('user', 'Pergunta para B', 15, { agent: 'Codex' })], { peerSeenAt })
  ], ...over })

  test('leva ao lado B só o que o lado A disse depois de peerSeenAt', () => {
    assert.equal(shareContext(makeState(), conv(15), 1), `${PEER}\nClaude CLI: Resposta de A`)
  })

  test('sem peerSeenAt leva tudo do outro lado, dizendo com quem o usuário falou', () => {
    assert.equal(shareContext(makeState(), conv(), 1), `${PEER}\nUsuário para Claude CLI: Pergunta para A\n\nClaude CLI: Resposta de A`)
  })

  test('resposta que começou antes de peerSeenAt e terminou depois entra (doneAt vale mais que ts)', () => {
    const c = makeConv({ panes: [makePane('claude', [msg('agent', 'Resposta longa de A', 10, { doneAt: 30, ...A })]), makePane('codex', [], { peerSeenAt: 20 })] })
    assert.equal(shareContext(makeState(), c, 1), `${PEER}\nClaude CLI: Resposta longa de A`)
    c.panes[1].peerSeenAt = 30
    assert.equal(shareContext(makeState(), c, 1), '')
  })

  test('seenMarks: só o que já tinha terminado no estado conta como visto, sem voltar atrás', () => {
    const profile = makeProfile({ memory: [
      { convId: 'c1', title: 'Esta', summary: 'x', updatedAt: 90 },
      { convId: 'c2', title: 'Outra', summary: 'y', updatedAt: 40 }
    ] })
    const c = makeConv({ profileId: 'p1', panes: [
      makePane('claude', [msg('user', 'Pergunta', 10), msg('agent', 'Curta', 12, { doneAt: 30 }), msg('agent', 'Ainda escrevendo', 35, { status: 'streaming' })]),
      makePane('codex', [], { peerSeenAt: 5, memSeenAt: 1 })
    ] })
    assert.deepEqual(seenMarks(makeState({ profiles: [profile] }), c, 1), { peerSeenAt: 30, memSeenAt: 40 })
    c.panes[1].peerSeenAt = 50
    c.panes[1].memSeenAt = 60
    assert.deepEqual(seenMarks(makeState({ profiles: [profile] }), c, 1), { peerSeenAt: 50, memSeenAt: 60 })
  })

  test('seenMarks: aviso do app, tarefa da Equipe e resposta sem texto não avançam a marca, porque o shareContext não os entrega', () => {
    const c = makeConv({ panes: [
      makePane('claude', [
        msg('agent', 'Ainda escrevendo', 20, { status: 'streaming', ...A }),
        msg('app', 'Modelo do CLI indisponível', 40),
        msg('peer', 'Tarefa da coordenadora', 45),
        msg('agent', '', 47, { doneAt: 48 })
      ]),
      makePane('codex', [], { peerSeenAt: 10 })
    ] })
    const marks = seenMarks(makeState(), c, 1)
    assert.equal(marks.peerSeenAt, 10)
    // A resposta que estava em andamento termina antes desses avisos: no envio seguinte ela ainda tem que chegar a B.
    c.panes[0].messages[0] = { ...c.panes[0].messages[0], status: 'done', doneAt: 30 }
    c.panes[1].peerSeenAt = marks.peerSeenAt
    assert.match(shareContext(makeState(), c, 1), /Claude CLI: Ainda escrevendo/)
  })

  test('nada novo do outro lado dá texto vazio; as falas do próprio lado nunca entram', () => {
    assert.equal(shareContext(makeState(), conv(20), 1), '')
    assert.doesNotMatch(shareContext(makeState(), conv(), 0), /Pergunta para A|Resposta de A/)
  })

  // POST-011: antes ficava só o fim (o começo sumia sem aviso); agora começo e fim, com o corte dito no texto.
  test('resposta do outro lado acima do limite leva começo e fim, com o corte sinalizado', () => {
    const c = makeConv({ panes: [makePane('claude', [msg('agent', 'início' + 'y'.repeat(9000), 1, A)]), makePane('codex')] })
    const out = shareContext(makeState(), c, 1)
    assert.ok(out.startsWith(`${PEER}\nClaude CLI: início`))
    assert.match(out, /\n\[… \d+ caracteres omitidos desta resposta …\]\ny+$/)
    assert.ok(out.length < 3300)
  })

  test('resumos novos de outras conversas do mesmo projeto vêm antes', () => {
    const profile = makeProfile({ name: 'Volitt', memory: [
      { convId: 'c1', title: 'Esta', summary: 'não entra', updatedAt: 50 },
      { convId: 'c2', title: 'Outra', summary: 'Fez X', updatedAt: 50 },
      { convId: 'c3', title: 'Velha', summary: 'já vista', updatedAt: 5 }
    ] })
    const c = conv(15, { profileId: 'p1' })
    c.panes[1].memSeenAt = 10
    assert.equal(shareContext(makeState({ profiles: [profile] }), c, 1),
      `Memória do projeto "Volitt" (resumos de outras conversas deste projeto):\n- Outra: Fez X\n\n${PEER}\nClaude CLI: Resposta de A`)
  })
})

describe('gitDiff', () => {
  // O texto do diff é montado no processo principal (tests/gitdiff.test.ts); o renderer só escolhe a pasta e a conexão.
  const state = () => makeState({ conversations: [makeConv({ path: 'C:/projeto' })] })

  test('pede o diff ao processo principal, com a conexão e a pasta da conversa', async () => {
    respond('gitDiff', async () => ({ ok: true, text: 'soma.ts | 2 +-\n\n+a', stat: 'soma.ts | 2 +-', paths: ['soma.ts'] }))
    assert.equal(await gitDiff(state(), 'c1'), 'soma.ts | 2 +-\n\n+a')
    assert.deepEqual(callsTo('gitDiff').map(([c, cwd]) => [c.id, cwd]), [['local', 'C:/projeto']])
  })

  test('git com erro ou sem resposta dá texto vazio', async () => {
    respond('gitDiff', async () => ({ ok: false, text: '', stat: '', paths: [] }))
    assert.equal(await gitDiff(state(), 'c1'), '')
    respond('gitDiff', async () => { throw new Error('ipc_refused:payload') })
    assert.equal(await gitDiff(state(), 'c1'), '')
  })

  test('usa a pasta do painel implementador quando ele tem pasta própria', async () => {
    respond('gitDiff', async () => ({ ok: true, text: '', stat: '', paths: [] }))
    const conv = makeConv({ path: 'C:/projeto', coordinator: 0, panes: [makePane('claude'), makePane('codex', [], { cwd: 'C:/projeto-wt/codex' })] })
    await gitDiff(makeState({ conversations: [conv] }), conv.id)
    assert.deepEqual(callsTo('gitDiff').map((a) => a[1]), ['C:/projeto-wt/codex'])
  })

  test('com a coordenação no lado B, a pasta própria do lado A é a do diff', async () => {
    respond('gitDiff', async () => ({ ok: true, text: '', stat: '', paths: [] }))
    const conv = makeConv({ path: 'C:/projeto', coordinator: 1, panes: [makePane('claude', [], { cwd: 'C:/projeto-wt/claude' }), makePane('codex', [], { cwd: 'C:/projeto-wt/codex' })] })
    await gitDiff(makeState({ conversations: [conv] }), conv.id)
    assert.deepEqual(callsTo('gitDiff').map((a) => a[1]), ['C:/projeto-wt/claude'])
  })
})

describe('gitDiff no git real (clone raso, sem commit)', () => {
  /**
   * Clone raso deste repositório: histórico que já existe, nenhum commit criado (o handoff filtra os casos que
   * criavam commit). O diff roda o git real no processo principal (collectDiff).
   */
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const repo = (t: { after: (fn: () => void) => void; skip: (why?: string) => void }) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-git-'))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
    try {
      execFileSync('git', ['clone', '-q', '--depth', '1', '--no-tags', '--config', 'core.autocrlf=false', pathToFileURL(repoRoot).href, dir], { stdio: 'pipe' })
    } catch { return null }
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe' })
    respond('gitDiff', (c, cwd) => collectDiff(c, cwd))
    return { dir, git, state: makeState({ conversations: [makeConv({ path: dir })] }) }
  }

  test('arquivo rastreado alterado aparece no stat e no diff', async (t) => {
    const r = repo(t)
    if (!r) return t.skip('clone indisponível')
    writeFileSync(join(r.dir, '.gitignore'), readFileSync(join(r.dir, '.gitignore'), 'utf8') + 'linha-nova-da-tarefa/\n')
    const out = await gitDiff(r.state, 'c1')
    assert.match(out, /^\.gitignore \| 1 \+$/m)
    assert.match(out, /^\+linha-nova-da-tarefa\/$/m)
  })

  test('arquivo novo, ainda fora do git, entra no diff sem mexer no índice', async (t) => {
    const r = repo(t)
    if (!r) return t.skip('clone indisponível')
    const index = r.git('ls-files', '--stage')
    writeFileSync(join(r.dir, 'novo.ts'), 'export const novo = 1\n')
    writeFileSync(join(r.dir, 'ignorado.log'), 'não entra\n')
    const out = await gitDiff(r.state, 'c1')
    assert.match(out, /novo\.ts/)
    assert.match(out, /^\+export const novo = 1$/m)
    assert.doesNotMatch(out, /ignorado|não entra/)
    assert.equal(r.git('status', '--porcelain'), '?? novo.ts\n')
    assert.equal(r.git('ls-files', '--stage'), index, 'o índice fica como estava')
  })
})

describe('applyEvent', () => {
  const empty = (): Msg => ({ id: 'r', from: 'agent', ts: 1, parts: [], status: 'streaming' })
  const replay = (events: AgentEvent[]) => events.reduce((m, ev) => applyEvent(m, ev, 'run1'), empty())
  const fixture = (kind: 'claude' | 'codex', file: string) => {
    const p = createParser(kind)
    return readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split('\n').flatMap((l) => p(l))
  }

  test('fixture real do Claude: texto, modelo, uso e fim', () => {
    assert.deepEqual(replay([...fixture('claude', 'claude-real.jsonl'), { t: 'done', ok: true }]), {
      id: 'r', from: 'agent', ts: 1, status: 'done', parts: [{ k: 'text', text: 'ok' }],
      meta: { model: 'claude-haiku-5-5', input: 2, output: 4, costUSD: 0.0044478700000000005, durationMs: 3274 }
    })
  })

  test('fixture real do Codex: erro de modelo e fim com erro, sem parts', () => {
    assert.deepEqual(replay([...fixture('codex', 'codex-real.jsonl'), { t: 'done', ok: false }]), {
      id: 'r', from: 'agent', ts: 1, status: 'error', parts: [],
      error: { message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.", kind: 'other' }
    })
  })

  test('ferramenta do Claude: início e resultado viram uma part só, seguida do texto', () => {
    const p = createParser('claude')
    const lines = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '3 passing' }] } },
      { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Pronto.' } } }
    ]
    const m = replay([...lines.flatMap((l) => p(JSON.stringify(l))), { t: 'done', ok: true }])
    assert.deepEqual(m.parts, [
      { k: 'tool', id: 't1', title: 'Bash · npm test', detail: JSON.stringify({ command: 'npm test' }, null, 2), output: '3 passing', status: 'done', images: undefined },
      { k: 'text', text: 'Pronto.' }
    ])
  })

  test('texto e pensamento: deltas se juntam; pensamento só com espaços não abre part', () => {
    const m = replay([
      { t: 'thinking', delta: '  \n' }, { t: 'thinking', delta: 'Vou ler' }, { t: 'thinking', delta: ' o código' },
      { t: 'text', delta: '\n\nResposta' }, { t: 'text', delta: ' final' }
    ])
    assert.deepEqual(m.parts, [{ k: 'thinking', text: 'Vou ler o código' }, { k: 'text', text: 'Resposta final' }])
  })

  test('avisos do CLI se acumulam numa part só, com os últimos 6000 caracteres', () => {
    assert.deepEqual(replay([{ t: 'log', text: 'aviso 1' }, { t: 'log', text: 'aviso 2' }]).parts,
      [{ k: 'tool', id: '__log', title: 'Avisos do CLI', status: 'done', output: 'aviso 1\naviso 2' }])
    const big = replay([{ t: 'log', text: 'a' }, { t: 'log', text: 'b'.repeat(7000) }])
    assert.equal((big.parts[0] as { output: string }).output, 'b'.repeat(6000))
  })

  test('permissão guarda o runId da execução', () => {
    assert.deepEqual(replay([{ t: 'permission', requestId: 'p1', title: 'Write · a.txt' }]).parts,
      [{ k: 'perm', requestId: 'p1', runId: 'run1', title: 'Write · a.txt', detail: undefined, state: 'pending' }])
  })

  test('fim: permissão pendente vira negada e ferramenta em andamento fecha conforme o resultado', () => {
    const evs: AgentEvent[] = [{ t: 'tool', id: 't1', title: 'Bash · ls', status: 'running' }, { t: 'permission', requestId: 'p1', title: 'Write · a.txt' }]
    const states = (m: Msg) => [m.status, ...m.parts.map((p) => (p.k === 'tool' ? p.status : p.k === 'perm' ? p.state : p.k))]
    assert.deepEqual(states(replay([...evs, { t: 'done', ok: true }])), ['done', 'done', 'denied'])
    assert.deepEqual(states(replay([...evs, { t: 'done', ok: false }])), ['error', 'error', 'denied'])
    assert.deepEqual(states(replay([...evs, { t: 'done', ok: false, stopped: true }])), ['stopped', 'error', 'denied'])
  })

  test('erro antes do fim deixa a mensagem com erro, mesmo com ok', () => {
    const m = replay([{ t: 'error', message: 'Cota esgotada', kind: 'quota' }, { t: 'done', ok: true }])
    assert.deepEqual([m.status, m.error], ['error', { message: 'Cota esgotada', kind: 'quota' }])
  })

  test('usage sem run, session sem modelo e caps não mudam a mensagem', () => {
    const m = empty()
    assert.equal(applyEvent(m, { t: 'usage', windows: [] }, 'r'), m)
    assert.equal(applyEvent(m, { t: 'session', sessionId: 's1' }, 'r'), m)
    assert.equal(applyEvent(m, { t: 'caps', models: [] }, 'r'), m)
  })
})

describe('send com contexto compartilhado', () => {
  const setup = () => {
    const conv = makeConv({ title: 'Nova conversa' })
    return { conv, ...mountEngine(makeState({ conversations: [conv] })) }
  }
  const lastPrompt = () => callsTo('run').at(-1)![0].prompt as string

  test('B recebe a resposta que A já tinha terminado', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    respond('run', async (req, onEvent) => {
      if (req.paneKey.endsWith(':0')) onEvent({ t: 'text', delta: 'Resposta final de A' })
      return { ok: true, text: '' }
    })
    const { conv, engine } = setup()
    await engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    clock = 2000
    await engine.send(conv.id, 1, 'Pergunta para B', { share: true })
    assert.match(lastPrompt(), /\nClaude CLI: Resposta final de A\n/)
    assert.match(lastPrompt(), /Mensagem do usuário para você:\nPergunta para B$/)
  })

  test('B envia enquanto A responde e depois recebe a resposta final de A', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    let finishA = () => {}
    respond('run', (req, onEvent) => {
      if (!req.paneKey.endsWith(':0')) return Promise.resolve<RunResult>({ ok: true, text: 'ok' })
      onEvent({ t: 'text', delta: 'Rascunho de A' })
      return new Promise<RunResult>((res) => {
        finishA = () => { onEvent({ t: 'text', delta: ' e resposta final de A' }); res({ ok: true, text: 'Rascunho de A e resposta final de A' }) }
      })
    })
    const { conv, engine } = setup()
    const a = engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    clock = 2000
    await engine.send(conv.id, 1, 'Primeira para B', { share: true })
    clock = 3000
    finishA()
    await a
    clock = 4000
    await engine.send(conv.id, 1, 'Segunda para B', { share: true })
    assert.match(lastPrompt(), /resposta final de A/)
  })

  // Visto no app: o Codex falhou por cota e, no envio seguinte, B disse que não havia resposta do outro agente.
  // O send marcava peerSeenAt (e memSeenAt) antes de rodar, então um envio que falhava consumia o contexto (CON-02).
  test('envio de B que falha não consome o contexto de A: o próximo envio ainda o leva', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    let failB = true
    respond('run', async (req, onEvent) => {
      if (req.paneKey.endsWith(':0')) { onEvent({ t: 'text', delta: 'Resposta final de A' }); return { ok: true, text: 'Resposta final de A' } }
      if (failB) return { ok: false, text: '', error: 'You’ve hit your usage limit.' }
      return { ok: true, text: 'ok' }
    })
    const { conv, engine } = setup()
    await engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    clock = 2000
    const r = await engine.send(conv.id, 1, 'Primeira para B', { share: true })
    assert.equal(r.ok, false)
    assert.match(lastPrompt(), /\nClaude CLI: Resposta final de A\n/)
    clock = 3000
    failB = false
    await engine.send(conv.id, 1, 'Primeira para B, de novo', { share: true })
    assert.match(lastPrompt(), /\nClaude CLI: Resposta final de A\n/)
  })

  test('modelo indisponível: a nova tentativa leva o contexto e, se der certo, ele conta como visto', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    respond('run', async (req, onEvent) => {
      if (req.paneKey.endsWith(':0')) { onEvent({ t: 'text', delta: 'Resposta final de A' }); return { ok: true, text: 'Resposta final de A' } }
      return req.model === 'gpt-livre' ? { ok: true, text: 'ok' } : { ok: false, text: '', error: 'model_not_found' }
    })
    const conv = makeConv({ title: 'Nova conversa' })
    const { engine, state } = mountEngine(makeState({ conversations: [conv], learnedModels: { codex: [{ id: 'gpt-livre', label: 'GPT livre' }] } }))
    await engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    clock = 2000
    const r = await engine.send(conv.id, 1, 'Pergunta para B', { share: true })
    assert.equal(r.ok, true)
    assert.equal(callsTo('run').length, 3)
    assert.match(lastPrompt(), /\nClaude CLI: Resposta final de A\n/)
    assert.ok(state().conversations[0].panes[1].peerSeenAt)
    clock = 3000
    await engine.send(conv.id, 1, 'Outra para B', { share: true })
    assert.doesNotMatch(lastPrompt(), /Resposta final de A/)
  })

  /** A responde em duas partes; finishA entrega o fim e encerra a execução de A. */
  const slowA = () => {
    const ctl = { finishA: () => {} }
    respond('run', (req, onEvent) => {
      if (!req.paneKey.endsWith(':0')) return Promise.resolve<RunResult>({ ok: true, text: 'ok' })
      onEvent({ t: 'text', delta: 'Rascunho de A' })
      return new Promise<RunResult>((res) => {
        ctl.finishA = () => { onEvent({ t: 'text', delta: ' e resposta final de A' }); res({ ok: true, text: 'Rascunho de A e resposta final de A' }) }
      })
    })
    return ctl
  }

  // Revisão do Copilot no PR 3: A termina no mesmo milissegundo em que B envia, mas B monta o prompt antes.
  test('A termina no mesmo milissegundo em que B envia: o envio seguinte de B leva a resposta final de A', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    const ctl = slowA()
    const { conv, engine } = setup()
    const a = engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    clock = 2000
    ctl.finishA()
    // O fim de A só é aplicado depois que B monta o prompt (o resto do send de A roda numa microtask).
    const b = engine.send(conv.id, 1, 'Primeira para B', { share: true })
    await Promise.all([a, b])
    clock = 3000
    await engine.send(conv.id, 1, 'Segunda para B', { share: true })
    assert.match(lastPrompt(), /resposta final de A/)
  })

  // No App, stateRef.current só recebe o estado novo na renderização: um envio logo depois do fim de A lê A ainda em andamento.
  test('B envia com um estado atrasado, em que A ainda responde: o envio seguinte de B leva a resposta final de A', async (t) => {
    let clock = 1000
    t.mock.method(Date, 'now', () => clock)
    const ctl = slowA()
    const conv = makeConv({ title: 'Nova conversa' })
    const { engine, render } = mountEngine(makeState({ conversations: [conv] }), { manualRender: true })
    const a = engine.send(conv.id, 0, 'Pergunta para A', { share: true })
    render()
    clock = 2000
    ctl.finishA()
    await a
    // A terminou em 2000, mas a tela ainda não renderizou: B, em 3000, ainda vê A respondendo.
    clock = 3000
    await engine.send(conv.id, 1, 'Primeira para B', { share: true })
    render()
    clock = 4000
    await engine.send(conv.id, 1, 'Segunda para B', { share: true })
    assert.match(lastPrompt(), /resposta final de A/)
  })
})
