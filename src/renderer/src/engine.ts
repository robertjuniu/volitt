import { useCallback, useRef, useState } from 'react'
import { capabilitiesFor, modelLabel } from '../../main/adapters'
import type { AgentDef, AgentEvent, Connection, RunResult, RunUsage, UsageSnapshot } from '../../shared/types'
import { getLang, t } from '../../shared/i18n'
import {
  artifactRefs, canAskOpinion, candidateChange, canChangeCriterion, canConfirm, canExtend, checkable, observedChange, parseReview, readCheckConfig, reserveStep, roundsAllowed, taskCheckAuth, taskDeadline, testFilesIn, vetoes,
  type Brief, type CheckRecord, type CheckRunResult, type ConfigProblem, type Criterion, type ReviewRecord, type TaskBinding, type TaskReason, type TaskState, type TeamTask
} from '../../shared/acceptance'
import { applyTaskEvent, nextEvent, OPEN_STATES, pendingCorrections, type Applied, type TaskEvent, type TaskEventBody } from '../../shared/task-events'
import { candidatePaths, summarize, type Candidate, type Snapshot } from '../../shared/candidate'
import { usageOf, type CallRecord, type CallRole, type CallStatus } from '../../shared/manifest'
import { reviewAccess, type ReviewAccess, type ReviewAccessRefusal } from '../../shared/review-access'
import { checkEvidence, reviewPrompt, WRITER_POLICY } from '../../shared/review-package'
import {
  api, catalogKey, mapConv, mapMsg, mapPane, uid, usageKey,
  type AppState, type Conversation, type Msg, type Pane, type PaneCfg, type Part
} from './state'
// task-view também importa deste módulo; de lá só vem uma função, usada na hora da chamada (sem uso no carregamento).
import { taskReasonText } from './task-view'

export type PaneStatus = 'idle' | 'thinking' | 'writing' | 'tool' | 'perm' | 'error' | 'done'
export interface Runtime { status: PaneStatus; runId?: string; startedAt?: number }
export const paneKey = (convId: string, idx: 0 | 1) => `${convId}:${idx}`
export const sessionKey = (c: Conversation, p: Pane) => `${c.connectionId}|${p.agentId}|${p.cwd ?? c.path}`

export function applyEvent(m: Msg, ev: AgentEvent, runId: string): Msg {
  const parts = [...m.parts]
  const last = parts[parts.length - 1]
  switch (ev.t) {
    case 'text':
    case 'thinking': {
      const k = ev.t
      if (last?.k === k) parts[parts.length - 1] = { ...last, text: last.text + ev.delta }
      else if (ev.delta.trim() || k === 'text') parts.push({ k, text: ev.delta.replace(/^\n+/, '') })
      return { ...m, parts }
    }
    case 'tool': {
      const i = parts.findIndex((p) => p.k === 'tool' && p.id === ev.id)
      if (i >= 0) {
        const old = parts[i] as Extract<Part, { k: 'tool' }>
        parts[i] = { ...old, title: ev.title || old.title, status: ev.status, output: ev.output ?? old.output, detail: ev.detail ?? old.detail, images: ev.images ? [...(old.images ?? []), ...ev.images] : old.images }
      } else parts.push({ k: 'tool', id: ev.id, title: ev.title || t('Ferramenta'), detail: ev.detail, output: ev.output, status: ev.status, images: ev.images })
      return { ...m, parts }
    }
    case 'permission':
      return { ...m, parts: [...parts, { k: 'perm', requestId: ev.requestId, runId, title: ev.title, detail: ev.detail, state: 'pending' }] }
    case 'log': {
      const i = parts.findIndex((p) => p.k === 'tool' && p.id === '__log')
      if (i >= 0) { const o = parts[i] as any; parts[i] = { ...o, output: (o.output + '\n' + ev.text).slice(-6000) } }
      else parts.push({ k: 'tool', id: '__log', title: t('Avisos do CLI'), status: 'done', output: ev.text })
      return { ...m, parts }
    }
    case 'usage':
      return ev.run ? { ...m, meta: { ...m.meta, input: ev.run.input, output: ev.run.output, costUSD: ev.run.costUSD, durationMs: ev.run.durationMs } } : m
    case 'session':
      return ev.model ? { ...m, meta: { ...m.meta, model: ev.model } } : m
    case 'error':
      return { ...m, error: { message: ev.message, kind: ev.kind } }
    case 'done':
      return { ...m, status: ev.stopped ? 'stopped' : m.error || !ev.ok ? 'error' : 'done',
        parts: parts.map((p) => (p.k === 'tool' && p.status === 'running' ? { ...p, status: ev.ok ? 'done' : 'error' } : p.k === 'perm' && p.state === 'pending' ? { ...p, state: 'denied' } : p)) }
    default:
      return m
  }
}

function statusFrom(ev: AgentEvent, cur: PaneStatus): PaneStatus {
  switch (ev.t) {
    case 'text': return 'writing'
    case 'thinking': return 'thinking'
    case 'tool': return ev.status === 'running' ? 'tool' : 'thinking'
    case 'permission': return 'perm'
    case 'error': return 'error'
    case 'done': return ev.ok ? 'done' : ev.stopped ? 'idle' : 'error'
    default: return cur
  }
}

export interface ToolRun { title: string; detail?: string; output?: string; status: string }
/** No Antigravity o esforço faz parte do ID: gemini-4-neon + Alto → gemini-4-neon-high. */
/** POST-013: catálogo do destino (sem conexão: o do agente, como a tela de modelos). */
const catalogOf = (s: AppState, agentId: string, connectionId?: string) => s.modelEfforts[connectionId ? catalogKey(s, connectionId, agentId) : agentId]
const slugEfforts = (s: AppState, agentId: string, model: string, connectionId?: string) => {
  const c = catalogOf(s, agentId, connectionId)
  return model && c?.slug ? c.map[model] : undefined
}
export function modelId(s: AppState, agentId: string, pane: PaneCfg, connectionId?: string): string | undefined {
  const v = slugEfforts(s, agentId, pane.model, connectionId)
  if (!v?.length) return pane.model || undefined
  return `${pane.model}-${v.includes(pane.effort) ? pane.effort : v.includes('medium') ? 'medium' : v[0]}`
}

const textOf = (m: Msg) => m.parts.map((x) => (x.k === 'text' ? x.text : '')).join('\n').trim()

/**
 * Esforço que vai para a CLI (E4 · T19): só um que o modelo escolhido oferece. Indisponível (Gemini, ACP, modelo sem
 * esse esforço) não é enviado: a CLI usa o padrão dela. A escolha manual suportada vai como está.
 * POST-013: vale o catálogo do destino da conversa. Modelo fora dele, destino sem diagnóstico próprio para um agente
 * que tem catálogo por modelo, ou modelo padrão com esforço que nem todo modelo do catálogo oferece: a flag não vai.
 * A escolha da pessoa continua salva no painel.
 */
export function effortFor(s: AppState, agent: AgentDef, pane: PaneCfg, connectionId?: string): string | undefined {
  if (!pane.effort || slugEfforts(s, agent.id, pane.model, connectionId)) return undefined
  const caps = capabilitiesFor(agent.kind)
  if (caps.effortUnavailable) return undefined
  const cat = catalogOf(s, agent.id, connectionId)
  if (!cat) {
    if (connectionId && s.modelEfforts[agent.id]) return undefined
    return caps.efforts.some((e) => e.id === pane.effort) ? pane.effort : undefined
  }
  if (cat.slug) return undefined
  if (pane.model) return cat.map[pane.model]?.includes(pane.effort) ? pane.effort : undefined
  const all = Object.values(cat.map)
  return all.length && all.every((v) => v.includes(pane.effort)) ? pane.effort : undefined
}

/**
 * CLIs auxiliares (título, resumo) que a conversa permite (E4 · T18): só as que ela já usa, e só numa conexão local.
 * Por SSH, o texto da conversa não vai para uma CLI desta máquina. Lista vazia: o app usa o texto local.
 */
export function helpersFor(s: AppState, c: Conversation): string[] {
  if (s.connections.find((x) => x.id === c.connectionId)?.kind !== 'local') return []
  const out: string[] = []
  for (const p of c.panes) {
    const a = s.agents.find((x) => x.id === p.agentId)
    const h = !a ? null : a.kind === 'acp' ? (/(^|[\\/])agy(\.(exe|cmd|bat))?$/i.test(a.command) ? 'agy' : null) : a.kind === 'plain' ? null : a.kind
    if (h && !out.includes(h)) out.push(h)
  }
  return out
}

const oneLine = (x: string, n: number) => { const v = x.replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n) + '…' : v }

/** Resumo sem modelo (E4 · T18): o último pedido e o começo da última resposta. */
export function localSummary(c: Conversation): string {
  const msgs = c.panes.flatMap((p) => p.messages).filter((m) => (m.from === 'user' || m.from === 'agent') && textOf(m)).sort((a, b) => a.ts - b.ts)
  const user = msgs.filter((m) => m.from === 'user').at(-1), agent = msgs.filter((m) => m.from === 'agent').at(-1)
  return [user && `${t('Pedido')}: ${oneLine(textOf(user), 200)}`, agent && `${t('Resposta')}: ${oneLine(textOf(agent), 300)}`].filter(Boolean).join('\n')
}

const TASK_WORD: Partial<Record<TaskState, string>> = {
  verified: 'verificada', test_passed: 'teste passou, aguardando conferência', delivered: 'entregue, aguardando conferência',
  answered: 'respondida sem alteração', vetoed: 'vetada pelo teste', pending: 'pendente', confirmed: 'confirmada por você'
}
/** Resumo sem modelo de uma tarefa da Equipe, para a memória do projeto: objetivo, situação, motivo da pendência e alterações. */
export function taskSummary(x: TeamTask): string {
  const why = taskReasonText(x.reason, x.note)
  return [`${t('Tarefa em equipe')}: ${oneLine(x.goal, 200)}`, `${t('Situação')}: ${t(TASK_WORD[x.state] ?? 'pendente')}`,
    why && `${t('Motivo')}: ${oneLine(why, 300)}`,
    x.diffStat && `${t('Alterações')}: ${oneLine(x.diffStat.split('\n').slice(0, 3).join('; '), 200)}`].filter(Boolean).join('\n')
}

/** Pasta comparável: barras normais, sem barra no fim e, no Windows, sem diferença de maiúsculas. */
const folderKey = (p: string) => { const x = p.replace(/\\/g, '/').replace(/\/+$/, ''); return api.platform === 'win32' ? x.toLowerCase() : x }

/** Pasta da escritora de uma conversa, para comparar inícios da Equipe (o processo principal confere de novo, com o caminho real). */
function writerFolder(c: Conversation) {
  return `${c.connectionId}|${folderKey(c.panes[(1 - c.coordinator) as 0 | 1].cwd ?? c.path)}`
}

/**
 * Vínculo de uma tentativa da Equipe (POST-002): papéis, IDs dos agentes, conexão e pasta de cada lado no início,
 * gravado na tarefa. Cada chamada confere o vínculo antes de despachar, inclusive na rodada pedida depois pela pessoa;
 * se algo mudou, a tarefa para antes de escrever (nunca escrever num destino e testar outro).
 */
const bindingOf = (c: Conversation): TaskBinding =>
  ({ coordinator: c.coordinator, agents: [c.panes[0].agentId, c.panes[1].agentId], connectionId: c.connectionId, cwds: [c.panes[0].cwd ?? c.path, c.panes[1].cwd ?? c.path] })
/** Pasta da implementadora de um vínculo, no mesmo formato de writerFolder (reserva de uma escritora por pasta). */
const bindingFolder = (b: TaskBinding) => `${b.connectionId}|${folderKey(b.cwds[1 - b.coordinator])}`
/** O que mudou desde o vínculo, numa frase para a pessoa (null = nada). Conversa apagada fica com o caminho de antes. */
function bindingDrift(b: TaskBinding, c: Conversation | undefined, agents: AgentDef[]): string | null {
  if (!c) return null
  if (c.coordinator !== b.coordinator) return t('os papéis foram trocados')
  if (c.connectionId !== b.connectionId) return t('a conexão mudou')
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id
  for (const i of [0, 1] as const) {
    const coord = i === b.coordinator
    if (c.panes[i].agentId !== b.agents[i]) {
      const v = { from: name(b.agents[i]), to: name(c.panes[i].agentId) }
      // Mesmo nome visível, outro cadastro (o nome é editável): a identidade é o ID.
      if (v.from === v.to) return coord ? t('a coordenadora {name} foi trocada por outra definição com o mesmo nome', { name: v.to }) : t('a implementadora {name} foi trocada por outra definição com o mesmo nome', { name: v.to })
      return coord ? t('o agente da coordenadora mudou de {from} para {to}', v) : t('o agente da implementadora mudou de {from} para {to}', v)
    }
    const cwd = c.panes[i].cwd ?? c.path
    if (folderKey(cwd) !== folderKey(b.cwds[i])) {
      const v = { from: b.cwds[i], to: cwd }
      return coord ? t('a pasta da coordenadora mudou de {from} para {to}', v) : t('a pasta da implementadora mudou de {from} para {to}', v)
    }
  }
  return null
}

const REFUSALS = new Set<ReviewAccessRefusal>(['unknown_agent', 'no_read_only_mode', 'transport_unverified', 'platform_unverified', 'read_unproven', 'config_permissive'])
/**
 * Leitura efetiva da coordenadora de uma conversa (POST-003). A matriz é condição necessária; quem decide é o processo
 * principal, pela configuração efetiva e pela prova da combinação. Sem resposta válida dele: não comprovada.
 */
async function coordAccess(s: AppState, conv: Conversation): Promise<ReviewAccess> {
  const ci = conv.coordinator
  const agent = s.agents.find((a) => a.id === conv.panes[ci].agentId)
  const conn = s.connections.find((c) => c.id === conv.connectionId)
  const base = reviewAccess({ kind: agent?.kind, connection: conn?.kind, platform: api.platform })
  if (!base.ok || !agent || !conn) return base
  const r = await Promise.resolve(api.readAccess(conn, agent, conv.panes[ci].cwd ?? conv.path)).catch(() => null)
  if (r?.ok === true && r.mode === base.mode) return base
  return { ok: false, reason: r?.ok === false && REFUSALS.has(r.reason) ? r.reason : 'read_unproven' }
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

/** SHA-256 do prompt, para o manifesto; sem a API de cripto, null (não informado). */
async function sha256(text: string): Promise<string | null> {
  try {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch { return null }
}
const bytes = (x: string) => new TextEncoder().encode(x).length

/** O que uma chamada deixa para o registro da tarefa (o motor da Equipe completa ordem, papel e rodada). */
export type CallMeta = Omit<CallRecord, 'n' | 'role' | 'round' | 'retry'>

/** Nome do agente de uma fala: o gravado nela; numa fala antiga, sem registro, o agente que está no lado agora. */
const saidBy = (m: Msg, current: string) => m.agent ?? current
/** Registro do agente de um lado para gravar na fala (vazio se o agente não estiver no cadastro). */
export function agentTag(s: AppState | null | undefined, c: Conversation, idx: 0 | 1): { agent?: string } {
  const a = s?.agents.find((x) => x.id === c.panes[idx].agentId)
  return a ? { agent: a.name } : {}
}

/** Conversa inteira em texto (os dois lados, em ordem), para resumos. */
export function conversationText(s: AppState, c: Conversation) {
  const name = (i: number) => s.agents.find((a) => a.id === c.panes[i].agentId)?.name ?? `Agente ${'AB'[i]}`
  return c.panes.flatMap((p, i) => p.messages.filter((m) => (m.from === 'user' || m.from === 'agent') && textOf(m))
    .map((m) => ({ ts: m.ts, line: m.from === 'user' ? `Usuário para ${saidBy(m, name(i))}: ${textOf(m)}` : `${saidBy(m, name(i))}: ${textOf(m)}` })))
    .sort((a, b) => a.ts - b.ts).map((x) => x.line).join('\n\n')
}

/** Falas de um lado só (para a troca de agente): o transcript inteiro e as últimas 3, literais. */
export function sideText(s: AppState, c: Conversation, idx: 0 | 1) {
  const name = s.agents.find((a) => a.id === c.panes[idx].agentId)?.name ?? 'Agente'
  const lines = c.panes[idx].messages.filter((m) => (m.from === 'user' || m.from === 'agent') && textOf(m))
    .map((m) => (m.from === 'user' ? `Usuário: ${textOf(m)}` : `${saidBy(m, name)}: ${textOf(m)}`))
  return { name, all: lines.join('\n\n'), recent: lines.slice(-3).map((l) => (l.length > 2500 ? l.slice(0, 2500) + '…' : l)).join('\n\n') }
}
/** Apresentação do Volitt, enviada uma vez por sessão (e de novo após troca de agente ou de pasta). Fica fora da tela. */
export function introText(s: AppState, c: Conversation, idx: 0 | 1) {
  const name = (i: number) => s.agents.find((a) => a.id === c.panes[i].agentId)?.name ?? `Agente ${'AB'[i]}`
  const me = name(idx), other = name(1 - idx), side = 'AB'[idx]
  const prof = c.profileId ? s.profiles.find((p) => p.id === c.profileId) : undefined
  const branch = c.panes[idx].branch, otherBranch = c.panes[1 - idx].branch
  if (getLang() === 'en') return [
    `Context: you are running inside Volitt, a desktop app that shows two AI coding agents side by side. You are ${me} (side ${side}); the other side is ${other}.`,
    'The user can talk to you, to the other agent, or to both as a Team. In Team mode Volitt runs the loop itself: one agent coordinates and reviews, the other implements, the project test command runs, and the coordinator gives its review (approve or ask for fixes) when its read-only mode is verified; the user confirms the result. You do not need to set that up.',
    `When the user talks to ${other}, Volitt forwards that conversation to you as context before your next message, and the same happens the other way. You cannot message ${other} directly; the user (or Team mode) carries information between you.`,
    prof && `Project: ${prof.name}${prof.instructions ? ` — instructions: ${prof.instructions}` : ''}.`,
    branch ? `You work on your own git worktree and branch (${branch}), separate from ${other}.` : otherBranch ? `${other} works on its own branch (${otherBranch}); you work in the main folder.` : `You and ${other} share the same folder: avoid editing the same files at the same time.`,
    'Do not mention this note unless asked.'
  ].filter(Boolean).join('\n')
  return [
    `Contexto: você está rodando dentro do Volitt, um app de desktop que mostra dois agentes de IA de programação lado a lado. Você é ${me} (lado ${side}); do outro lado está ${other}.`,
    'O usuário pode falar com você, com o outro agente ou com os dois como Equipe. No modo Equipe o próprio Volitt conduz o ciclo: um agente coordena e revisa, o outro implementa, o comando de teste do projeto roda e a coordenadora dá o parecer (aprova ou pede correções) quando o modo só leitura dela foi conferido; quem confirma o resultado é o usuário. Você não precisa montar isso.',
    `Quando o usuário fala com ${other}, o Volitt te repassa essa conversa como contexto antes da sua próxima mensagem, e o mesmo vale no sentido contrário. Você não manda mensagens direto para ${other}; quem leva informação entre vocês é o usuário (ou o modo Equipe).`,
    prof && `Projeto: ${prof.name}${prof.instructions ? ` — instruções: ${prof.instructions}` : ''}.`,
    branch ? `Você trabalha num git worktree e branch próprios (${branch}), separados de ${other}.` : otherBranch ? `${other} trabalha numa branch própria (${otherBranch}); você trabalha na pasta principal.` : `Você e ${other} usam a mesma pasta: evitem editar os mesmos arquivos ao mesmo tempo.`,
    'Não mencione esta nota a menos que perguntem.'
  ].filter(Boolean).join('\n')
}

const handoffText = (h: NonNullable<Pane['handoff']>) =>
  [h.intro ?? `Você assumiu este lado da conversa no lugar de ${h.from}.`, h.summary && `Resumo do que já foi feito aqui:\n${h.summary}`, h.recent && `Últimas mensagens antes da troca:\n${h.recent}`].filter(Boolean).join('\n\n')

/** Fala do outro lado que o contexto compartilhado repassa: do usuário ou do agente, com texto. Avisos do app e tarefas da Equipe ficam de fora. */
const isSharedMsg = (m: Msg) => (m.from === 'user' || m.from === 'agent') && !!textOf(m)

/** O que este lado ainda não viu: falas do outro lado desde a última vez e resumos novos de outras conversas do mesmo projeto. */
/** Limite do que o contexto compartilhado repassa de uma vez; uma resposta longa leva começo e fim (POST-011). */
const PEER_LIMIT = 8000, PEER_ITEM = 3000

/** Corta o meio de um texto longo, dizendo quanto ficou de fora. */
function cutMiddle(text: string, max: number) {
  if (text.length <= max) return text
  const keep = max - 60, head = Math.ceil(keep / 2), tail = keep - head
  return `${text.slice(0, head)}\n[… ${text.length - head - tail} caracteres omitidos desta resposta …]\n${text.slice(-tail)}`
}

/**
 * Falas do outro lado desde a marca, dentro do limite (POST-011). As falas da pessoa (os pedidos e requisitos) entram
 * todas e inteiras; as respostas longas levam começo e fim, com o corte dito no texto; se ainda faltar espaço, as
 * respostas mais antigas viram uma linha com o tamanho. Nada some em silêncio: o que não entrou está sinalizado.
 */
function peerText(fresh: Msg[], oname: string) {
  const lines: (string | null)[] = fresh.map((m) => (m.from === 'user' ? `Usuário para ${saidBy(m, oname)}: ${textOf(m)}` : null))
  let room = PEER_LIMIT - lines.reduce((n, l) => n + (l?.length ?? 0), 0)
  for (let i = fresh.length - 1; i >= 0; i--) {
    if (lines[i] !== null) continue
    const who = saidBy(fresh[i], oname), full = textOf(fresh[i]), line = `${who}: ${cutMiddle(full, PEER_ITEM)}`
    lines[i] = line.length <= room ? line : `${who}: [resposta omitida por tamanho: ${full.length} caracteres]`
    room -= lines[i]!.length
  }
  return lines.join('\n\n')
}

export function shareContext(s: AppState, c: Conversation, idx: 0 | 1) {
  const pane = c.panes[idx], other = c.panes[1 - idx]
  const oname = s.agents.find((a) => a.id === other.agentId)?.name ?? 'o outro agente'
  // Uma resposta que terminou depois do último envio deste lado entra de novo, já completa, mesmo tendo começado antes.
  const peer = peerText(other.messages.filter((m) => (m.doneAt ?? m.ts) > (pane.peerSeenAt ?? 0) && isSharedMsg(m)), oname)
  const prof = c.profileId ? s.profiles.find((p) => p.id === c.profileId) : undefined
  const mem = (prof?.memory ?? []).filter((m) => m.convId !== c.id && m.updatedAt > (pane.memSeenAt ?? 0))
  return [
    mem.length && `Memória do projeto "${prof!.name}" (resumos de outras conversas deste projeto):\n${mem.map((m) => `- ${m.title}: ${m.summary}`).join('\n')}`,
    peer && `Nesta conversa o usuário também fala com ${oname}. O que foi dito lá desde a sua última resposta:\n${peer}`
  ].filter(Boolean).join('\n\n')
}

/**
 * Até onde vai o que o shareContext deste mesmo estado entregou: o horário mais recente entre as falas já terminadas
 * do outro lado e entre os resumos de outras conversas do projeto. Sai do estado, e não do relógio: o estado pode estar
 * atrasado (no App ele só é atualizado na renderização) e o outro lado pode terminar no mesmo milissegundo. Uma resposta
 * ainda em andamento nesse estado fica de fora e entra completa no envio seguinte. Só contam as falas que o shareContext
 * repassa (isSharedMsg): um aviso do app que ele não entrega não pode empurrar a marca para depois dessa resposta.
 */
export function seenMarks(s: AppState, c: Conversation, idx: 0 | 1) {
  const pane = c.panes[idx], other = c.panes[1 - idx]
  const prof = c.profileId ? s.profiles.find((p) => p.id === c.profileId) : undefined
  let peerSeenAt = pane.peerSeenAt ?? 0, memSeenAt = pane.memSeenAt ?? 0
  for (const m of other.messages) if (m.status !== 'streaming' && isSharedMsg(m)) peerSeenAt = Math.max(peerSeenAt, m.doneAt ?? m.ts)
  for (const m of prof?.memory ?? []) if (m.convId !== c.id) memSeenAt = Math.max(memSeenAt, m.updatedAt)
  return { peerSeenAt, memSeenAt }
}

export interface SendOpts { modeOverride?: string; userText?: string; from?: Msg['from']; peer?: string; attachments?: string[]; silentUser?: boolean; modelOverride?: string
  /** Junta o que foi dito do outro lado e a memória do projeto (mensagens do usuário fora da Equipe). */
  share?: boolean
  /** Passo do próprio ciclo da Equipe: nunca entra na fila. */
  team?: boolean
  /** Sessão nova só para este passo (revisão da Equipe): não retoma nem substitui a sessão do painel. */
  fresh?: boolean
  /** Fim do tempo total da tarefa (epoch ms, E4 · T19): o executor recebe o que falta e interrompe no prazo. */
  deadlineAt?: number
  /** Registro da chamada (E4 · T17), chamado antes de send devolver. */
  onCall?: (c: CallMeta) => void
  /** Tarefa da Equipe que faz a chamada (E5 · T23): o main guarda a etiqueta com a execução. */
  task?: { id: string; role: CallRole; revision: number } }

/** Execução que seguiu no main enquanto a tela recarregava (E5 · T23). */
type ActiveRun = Awaited<ReturnType<typeof api.agentActive>>[number]

/** Resultado de um envio: na Equipe, o modelo liberado na conta vem em modelFallback (sem reenvio automático). */
export type SendResult = RunResult & { tools?: ToolRun[]; modelFallback?: string; bridge?: boolean }

/** Por que a coordenadora não trabalha sozinha nesta combinação (matriz de permissões, E3 · T13). */
export function reviewAccessText(r: ReviewAccessRefusal): string {
  if (r === 'no_read_only_mode') return t('este CLI não tem modo só leitura garantido')
  if (r === 'transport_unverified') return t('o modo só leitura ainda não foi conferido por SSH')
  if (r === 'platform_unverified') return t('o modo só leitura só foi conferido no Windows')
  if (r === 'read_unproven') return t('a leitura exclusiva desta combinação (CLI, configuração, sistema e conexão) não foi comprovada neste computador')
  if (r === 'config_permissive') return t('a configuração do CLI libera escrita ou comandos sem perguntar')
  return t('agente não encontrado')
}

/** Início da Equipe: um só ciclo por conversa. Repetir a mesma intenção devolve o ciclo em andamento; outro objetivo entra na fila. */
/** busy: outra conversa roda a Equipe na mesma pasta (taskId é o dela); nada começou aqui. */
export interface TeamStart { status: 'started' | 'running' | 'queued' | 'busy'; taskId: string }
interface TeamRun { taskId: string; goal: string; cancelled: boolean; folder: string }


export function useEngine(stateRef: React.MutableRefObject<AppState | null>, update: (fn: (s: AppState) => AppState) => void) {
  const [runtime, setRuntime] = useState<Record<string, Runtime>>({})
  const [team, setTeam] = useState<Record<string, { phase: string; round: number }>>({})
  // Ciclo da Equipe de cada conversa, reservado antes do primeiro await: as mensagens na fila vão junto da próxima
  // etapa, não num turno à parte, e o Parar cancela só este ciclo.
  const teamRuns = useRef(new Map<string, TeamRun>())
  // Tarefas com o teste rodando a pedido do usuário, depois da entrega.
  const [laterChecks, setLaterChecks] = useState<Record<string, true>>({})
  /** Tarefas cuja pasta está sendo reconferida ao abrir a conversa (o cartão mostra a espera). */
  const [rechecking, setRechecking] = useState<Record<string, true>>({})
  const runIds = useRef<Record<string, string>>({})
  // Teste do projeto rodando em cada conversa (id para o Parar conseguir interrompê-lo).
  const shellRuns = useRef<Record<string, string>>({})
  // Resumo da conversa (E4 · T18): só a resposta do pedido mais recente vale (uma atrasada não vence a nova).
  const summarySeq = useRef(new Map<string, number>())
  // Chamadas auxiliares (título, resumo) por conversa: o registro da tarefa conta as feitas durante ela.
  const helperCalls = useRef(new Map<string, number>())
  const countHelper = (convId: string) => helperCalls.current.set(convId, (helperCalls.current.get(convId) ?? 0) + 1)

  const setRt = useCallback((k: string, r: Partial<Runtime> | null) =>
    setRuntime((rt) => { const n = { ...rt }; if (r === null) delete n[k]; else n[k] = { ...(rt[k] ?? { status: 'idle' }), ...r } as Runtime; return n }), [])

  const appendMsg = useCallback((convId: string, idx: 0 | 1, msg: Msg) =>
    update((s) => mapPane(s, convId, idx, (p) => ({ ...p, messages: [...p.messages, msg] }))), [update])

  /** Envia uma mensagem para um dos painéis e acompanha o streaming. */
  const send = useCallback(async (convId: string, idx: 0 | 1, prompt: string, o: SendOpts = {}): Promise<SendResult> => {
    const s = stateRef.current!
    const conv = s.conversations.find((c) => c.id === convId)!
    const pane = conv.panes[idx]
    const agent = s.agents.find((a) => a.id === pane.agentId)
    const connection = s.connections.find((c) => c.id === conv.connectionId)
    const k = paneKey(convId, idx)
    // Cada fala guarda o agente deste lado agora: depois de uma troca, o repasse continua dizendo quem disse o quê.
    const by = agentTag(s, conv, idx)
    // Agente ocupado: a mensagem do usuário entra na fila e é entregue quando ele terminar o passo atual.
    // Equipe rodando: a mensagem também espera, mesmo com o lado parado entre etapas (teste, diff), para não rodar junto com o ciclo.
    if ((runIds.current[k] || (teamRuns.current.has(convId) && !o.team)) && (o.from ?? 'user') === 'user') {
      appendMsg(convId, idx, { id: uid(), from: 'user', ...by, ts: Date.now(), parts: [{ k: 'text', text: o.userText ?? prompt }], status: 'queued', files: o.attachments })
      return { ok: true, text: '' }
    }
    if (!agent || !connection) {
      const error = !agent ? t('Agente não configurado.') : t('Conexão removida: escolha outra nas configurações.')
      appendMsg(convId, idx, { id: uid(), from: 'app', ts: Date.now(), parts: [], status: 'error', error: { message: error } })
      return { ok: false, text: '', error }
    }
    const runId = uid()
    runIds.current[k] = runId
    const sk = sessionKey(conv, pane)
    // Comandos com barra (/compact, /clear…) vão puros: texto antes deles quebraria o comando.
    const slash = prompt.trimStart().startsWith('/')
    const intro = !slash && !pane.introduced && introText(s, conv, idx)
    // Mensagens que o usuário mandou enquanto este lado trabalhava (por ex. no meio do ciclo da Equipe).
    const waiting = slash ? [] : pane.messages.filter((m) => m.status === 'queued')
    const notes = waiting.length ? `${getLang() === 'en' ? 'Messages the user sent while you were working:' : 'Mensagens que o usuário mandou enquanto você trabalhava:'}\n${waiting.map((m) => `- ${textOf(m)}`).join('\n')}` : ''
    if (waiting.length) {
      const ids = new Set(waiting.map((m) => m.id))
      update((st) => mapPane(st, convId, idx, (p) => ({ ...p, messages: p.messages.map((m) => (ids.has(m.id) ? { ...m, status: 'done' } : m)) })))
      o = { ...o, attachments: [...(o.attachments ?? []), ...waiting.flatMap((m) => m.files ?? [])] }
    }
    // POST-018: uma sessão nova só desta mensagem (revisão, segunda opinião) não leva o repasse do painel nem o consome.
    const carry = !o.fresh && pane.handoff
    const shared = slash ? '' : [intro, carry && handoffText(carry), o.share && shareContext(s, conv, idx), notes].filter(Boolean).join('\n\n')
    const full = shared ? `${shared}\n\n${o.from === 'peer' ? 'Mensagem para você:' : 'Mensagem do usuário para você:'}\n${prompt}` : prompt
    if (!slash && !o.fresh && (carry || intro)) update((st) => mapPane(st, convId, idx, (p) => ({ ...p, handoff: undefined, introduced: true })))
    // O contexto compartilhado só conta como visto quando o envio dá certo: se falhar, o próximo envio o leva de novo.
    // A marca sai do mesmo estado `s` que montou o prompt (veja seenMarks), nunca menor que a anterior.
    const seen = seenMarks(s, conv, idx)
    const markSeen = () => { if (o.share && !slash) update((st) => mapPane(st, convId, idx, (p) => ({ ...p,
      peerSeenAt: Math.max(p.peerSeenAt ?? 0, seen.peerSeenAt), memSeenAt: Math.max(p.memSeenAt ?? 0, seen.memSeenAt) }))) }
    // O anexo fica registrado na mensagem (E7 · T29): é assim que a limpeza sabe que ele está em uso.
    if (!o.silentUser) appendMsg(convId, idx, { id: uid(), from: o.from ?? 'user', peer: o.peer, ...by, ts: Date.now(), parts: [{ k: 'text', text: o.userText ?? prompt }], ...(o.attachments?.length ? { files: o.attachments } : {}) })
    const replyId = uid()
    appendMsg(convId, idx, { id: replyId, from: 'agent', ...by, ts: Date.now(), parts: [], status: 'streaming' })
    // Primeira mensagem dá nome à conversa.
    update((st) => mapConv(st, convId, (c) => (c.title === 'Nova conversa' && (o.from ?? 'user') === 'user'
      ? { ...c, title: (o.userText ?? prompt).replace(/\s+/g, ' ').slice(0, 60), autoTitle: true } : c)))
    setRt(k, { status: 'thinking', runId, startedAt: Date.now() })

    // Eventos chegam em rajadas; aplicamos uma vez por quadro para a leitura ficar estável.
    // Ferramentas executadas, com a saída real: viram evidência na revisão em equipe.
    const tools = new Map<string, ToolRun>()
    let queue: AgentEvent[] = []
    let frame = 0
    // Número do último evento recebido (E5 · T23): gravado na resposta para a tela recarregada continuar dali.
    let seqQ = 0
    const flush = () => {
      frame = 0
      const evs = queue; queue = []
      const upTo = seqQ
      if (!evs.length) return
      update((st) => {
        let next = mapPane(st, convId, idx, (p) => {
          let np = p
          for (const ev of evs) {
            np = mapMsg(np, replyId, (m) => applyEvent(m, ev, runId))
            if (ev.t === 'session' && !o.fresh) np = { ...np, sessionId: ev.sessionId, sessionKey: sk }
            if (ev.t === 'usage' && ev.run?.context) np = { ...np, ctx: { used: ev.run.context, window: ev.run.contextWindow } }
          }
          return upTo ? mapMsg(np, replyId, (m) => ({ ...m, runSeq: upTo })) : np
        })
        for (const ev of evs) {
          const uk = usageKey(connection.id, agent.id)
          if (ev.t === 'usage' || (ev.t === 'session' && ev.plan)) {
            const prev = next.usage[uk] ?? { updatedAt: 0 }
            next = { ...next, usage: { ...next.usage, [uk]: {
              ...prev, updatedAt: Date.now(),
              ...(ev.t === 'usage' && ev.windows ? { windows: ev.windows } : {}),
              ...(ev.t === 'usage' && ev.run ? { lastRun: ev.run } : {}),
              ...(ev.t === 'session' && ev.plan ? { plan: ev.plan } : {})
            } } }
          }
          if (ev.t === 'session' && ev.model && !next.modelEfforts[agent.id]) {
            const known = [...capabilitiesFor(agent.kind).models, ...(next.learnedModels[agent.id] ?? [])]
            if (!known.some((m) => m.id === ev.model || modelLabel(m.id) === modelLabel(ev.model!))) next = { ...next, learnedModels: { ...next.learnedModels, [agent.id]: [...(next.learnedModels[agent.id] ?? []), { id: ev.model, label: modelLabel(ev.model) }] } }
          }
          if (ev.t === 'caps' && (ev.models || ev.modes)) next = { ...next, acpCaps: { ...next.acpCaps, [agent.id]: { models: ev.models, modes: ev.modes } } }
          if (ev.t === 'caps' && ev.commands?.length) next = { ...next, cliCommands: { ...next.cliCommands, [agent.id]: ev.commands } }
        }
        return next
      })
      setRuntime((rt) => ({ ...rt, [k]: { ...(rt[k] ?? { status: 'idle' }), status: evs.reduce((st, ev) => statusFrom(ev, st), rt[k]?.status ?? 'thinking') } }))
    }

    // Registro da chamada (E4 · T17): o que foi pedido, o que a CLI informou, tempos e tamanhos; nunca o texto.
    const model = o.modelOverride ?? modelId(s, agent.id, pane, connection.id), effort = effortFor(s, agent, pane, connection.id)
    const startedAt = Date.now(), t0 = performance.now(), hash = o.onCall ? sha256(full) : null
    let seenModel: string | undefined, plan: UsageSnapshot['plan'] | undefined, usage: RunUsage | undefined, errKind: string | undefined
    // POST-007: depois do fim (ou da falha da ponte), eventos atrasados não reabrem a resposta.
    let closed = false, ended = false
    const runP = api.run({
      runId, paneKey: k, connection, agent, cwd: pane.cwd ?? conv.path, prompt: full, ensureDir: conv.scratch,
      model, effort, mode: (o.modeOverride ?? pane.mode) || undefined,
      sessionId: !o.fresh && pane.sessionKey === sk ? pane.sessionId : undefined,
      attachments: o.attachments, msgId: replyId, ...(o.task ? { task: o.task } : {}),
      ...(o.deadlineAt ? { deadlineMs: Math.max(1, Math.round(o.deadlineAt - Date.now())) } : {})
    }, (ev, seq) => {
      if (closed) return
      if (seq) seqQ = seq
      if (ev.t === 'session') { seenModel = ev.model ?? seenModel; plan = ev.plan ?? plan }
      if (ev.t === 'usage' && ev.run) usage = ev.run
      if (ev.t === 'error' && ev.kind) errKind = ev.kind
      if (ev.t === 'tool' && ev.id !== '__log') {
        const o = tools.get(ev.id)
        tools.set(ev.id, { title: ev.title || o?.title || '', detail: ev.detail ?? o?.detail, output: ev.output ?? o?.output, status: ev.status })
      }
      queue.push(ev)
      if (!frame) frame = requestAnimationFrame(flush)
    })
    // POST-008: o recibo da tentativa existe desde o despacho (status started); o fim, quando chega, o substitui.
    if (o.onCall) void Promise.resolve(hash).then((promptHash) => {
      if (ended) return
      o.onCall!({ agentKind: agent.kind, transport: connection.kind === 'ssh' ? 'ssh' : 'local', model: { requested: model ?? null, observed: null },
        effort: { requested: effort ?? null, observed: null }, auth: null, promptHash, promptBytes: bytes(full), outputBytes: 0, startedAt, durationMs: 0,
        usage: null, status: 'started', cause: null })
    })
    let res: RunResult & { bridge?: boolean }
    try { res = await runP } catch {
      // POST-007: a ponte rejeitou (antes ou depois do despacho). O host diz se a execução existe; se existe, ninguém
      // mais a acompanha, então ela é interrompida. Em qualquer caso o fim é incerto e nada é reenviado sozinho.
      const live = await Promise.resolve(api.agentActive()).then((rs) => (Array.isArray(rs) ? rs.some((r) => r.runId === runId) : null), () => null)
      if (live) await Promise.resolve(api.stop(runId)).catch(() => {})
      const error = live ? t('A comunicação com o processo do app falhou durante a execução, que foi interrompida. Confira a pasta: o agente pode ter alterado arquivos.')
        : t('A comunicação com o processo do app falhou; não dá para saber se o agente chegou a rodar. Confira a pasta antes de pedir de novo.')
      queue.push({ t: 'error', message: error })
      res = { ok: false, text: '', uncertain: true, bridge: true, error }
    }
    closed = true
    // O evento 'done' pode chegar depois da resposta do IPC; garantimos o fim da mensagem aqui.
    queue.push({ t: 'done', ok: res.ok, stopped: !!res.stopped })
    cancelAnimationFrame(frame); flush()
    update((st) => mapPane(st, convId, idx, (p) => mapMsg(p, replyId, (m) => ({ ...m, doneAt: Date.now() }))))
    if (res.ok) markSeen()
    if (runIds.current[k] === runId) delete runIds.current[k]
    // O modelo do config do CLI pode não existir na conta (ex.: Codex com ChatGPT): troca uma vez por um modelo liberado.
    const alt = stateRef.current?.learnedModels[agent.id]?.[0]
    const unavailable = !res.ok && !res.stopped && !res.uncertain && !pane.model && !o.modelOverride && !!alt && /model_not_found|model is not supported|not in .*catalog|unknown model/i.test(res.error ?? '')
    if (o.onCall) {
      const status: CallStatus = res.ok ? 'ok' : res.stopped ? 'stopped' : res.endedBy === 'deadline' ? 'deadline' : res.uncertain ? 'uncertain' : 'error'
      const promptHash = await hash
      ended = true
      o.onCall({
        agentKind: agent.kind, transport: connection.kind === 'ssh' ? 'ssh' : 'local',
        model: { requested: model ?? null, observed: seenModel ?? null }, effort: { requested: effort ?? null, observed: null },
        auth: plan ?? null, promptHash, promptBytes: bytes(full), outputBytes: bytes(res.text ?? ''),
        startedAt, durationMs: Math.max(0, Math.round(performance.now() - t0)), ...(res.waitMs ? { waitMs: res.waitMs } : {}),
        usage: usageOf(agent.kind, usage),
        status, cause: status === 'ok' || status === 'stopped' ? null : unavailable ? 'model_unavailable' : res.bridge ? 'bridge' : status === 'error' ? (errKind ?? 'other') : status
      })
    }
    // Na Equipe, o app não reenvia sozinho: devolve o modelo liberado e o ciclo decide, dentro do orçamento (E4 · T19).
    let modelFallback: string | undefined
    if (unavailable && o.team) {
      modelFallback = alt!.id
      update((st) => mapPane(st, convId, idx, (p) => ({ ...p, model: alt!.id })))
      appendMsg(convId, idx, { id: uid(), from: 'app', ts: Date.now(), parts: [{ k: 'text', text: t('Modelo do CLI indisponível na conta. Usando {model}.', { model: alt!.label }) }], status: 'done' })
    }
    if (unavailable && !o.team && alt) {
      update((st) => mapPane(st, convId, idx, (p) => ({ ...p, model: alt.id, messages: p.messages.filter((m) => m.id !== replyId) })))
      appendMsg(convId, idx, { id: uid(), from: 'app', ts: Date.now(), parts: [{ k: 'text', text: t('Modelo do CLI indisponível na conta. Usando {model}.', { model: alt.label }) }], status: 'done' })
      // A nova tentativa já leva o contexto em `full`; se ela der certo, ele conta como visto.
      const retry = await sendRef.current(convId, idx, full, { ...o, share: false, silentUser: true, modelOverride: alt.id })
      if (retry.ok) markSeen()
      return retry
    }
    setRt(k, { status: res.ok ? 'done' : res.stopped ? 'idle' : 'error', runId: undefined })
    // Primeira resposta: troca o título provisório por um resumo curto (se o usuário não renomeou antes).
    // Na Equipe, nenhum título ou resumo por modelo (E4 · T18): o ciclo grava um resumo local no fim.
    const cv = stateRef.current?.conversations.find((c) => c.id === convId)
    if (res.ok && cv?.profileId && !o.team) rememberConversation(convId)
    refreshUsage(connection, agent)
    // Codex não diz o contexto no exec: vem do arquivo da sessão (só local).
    const sid = stateRef.current?.conversations.find((c) => c.id === convId)?.panes[idx].sessionId
    if (res.ok && agent.kind === 'codex' && connection.kind === 'local' && sid) api.codexContext(sid).then((r) => {
      if (r) update((st) => mapPane(st, convId, idx, (p) => ({ ...p, ctx: { used: r.context, window: r.contextWindow } })))
    })
    if (!teamRuns.current.has(convId)) flushQueued(convId, idx)
    if (res.ok && cv?.autoTitle && !o.team) {
      const provisional = cv.title
      update((st) => mapConv(st, convId, (c) => ({ ...c, autoTitle: false })))
      // Só com as CLIs que a conversa já usa, nesta máquina; sem nenhuma, fica o título local (o começo da mensagem).
      const helpers = helpersFor(stateRef.current!, cv)
      if (helpers.length) {
        countHelper(convId)
        api.makeTitle(`Usuário: ${o.userText ?? prompt}\n\nResposta: ${res.text.slice(0, 1500)}`, helpers).then((t) => {
          if (t) update((st) => mapConv(st, convId, (c) => (c.title === provisional ? { ...c, title: t } : c)))
        }).catch(() => {})
      }
    }
    return { ...res, tools: [...tools.values()], ...(modelFallback ? { modelFallback } : {}) }
  }, [stateRef, update, appendMsg, setRt])
  const sendRef = useRef(send)
  sendRef.current = send

  /** Entrega, como um turno novo, as mensagens que ficaram na fila enquanto o agente trabalhava. */
  const flushQueued = (convId: string, idx: 0 | 1) => {
    const pane = stateRef.current?.conversations.find((c) => c.id === convId)?.panes[idx]
    const waiting = pane?.messages.filter((m) => m.status === 'queued') ?? []
    if (!waiting.length || runIds.current[paneKey(convId, idx)]) return
    const ids = new Set(waiting.map((m) => m.id))
    update((st) => mapPane(st, convId, idx, (p) => ({ ...p, messages: p.messages.map((m) => (ids.has(m.id) ? { ...m, status: 'done' } : m)) })))
    // Já estão na tela: vão sem repetir a mensagem do usuário.
    setTimeout(() => sendRef.current(convId, idx, waiting.map(textOf).join('\n\n'), { share: true, silentUser: true, attachments: waiting.flatMap((m) => m.files ?? []) }), 0)
  }

  /** Cota informada por comando (Antigravity): relida depois de cada resposta. */
  const refreshUsage = (c: Connection, a: AgentDef) => api.fetchUsage(c, a).then((windows) => {
    if (windows) update((st) => ({ ...st, usage: { ...st.usage, [usageKey(c.id, a.id)]: { ...st.usage[usageKey(c.id, a.id)], windows, plan: 'subscription', updatedAt: Date.now() } } }))
  }).catch(() => {})

  /**
   * Atualiza o resumo desta conversa na memória do projeto, em segundo plano (E4 · T18). Só a resposta do pedido mais
   * recente vale, e só enquanto a conversa existir. O modelo auxiliar é uma CLI que a conversa já usa, nesta máquina;
   * sem nenhuma (SSH, agy por .cmd) ou sem resposta, vale o texto local. `local`: grava direto, sem modelo.
   */
  const rememberConversation = (convId: string, local?: string) => {
    const s = stateRef.current
    const c = s?.conversations.find((x) => x.id === convId)
    if (!s || !c?.profileId) return
    const seq = (summarySeq.current.get(convId) ?? 0) + 1
    summarySeq.current.set(convId, seq)
    const fallback = local ?? localSummary(c)
    const write = (summary: string) => update((st) => {
      const cv = st.conversations.find((x) => x.id === convId)
      if (summarySeq.current.get(convId) !== seq || !cv || !summary) return st
      return { ...st, profiles: st.profiles.map((p) => (p.id !== c.profileId ? p
        : { ...p, memory: [...(p.memory ?? []).filter((m) => m.convId !== convId), { convId, title: cv.title, summary, updatedAt: Date.now() }] })) }
    })
    const helpers = local ? [] : helpersFor(s, c)
    if (!helpers.length) return write(fallback)
    countHelper(convId)
    api.makeSummary(conversationText(s, c).slice(-6000), helpers).then((summary) => write(summary || fallback), () => write(fallback))
  }

  const stop = useCallback((convId: string) => {
    const run = teamRuns.current.get(convId)
    if (run) run.cancelled = true
    for (const idx of [0, 1] as const) { const r = runIds.current[paneKey(convId, idx)]; if (r) api.stop(r) }
    const sh = shellRuns.current[convId]; if (sh) api.stopShell(sh)
  }, [])

  const answer = useCallback((convId: string, idx: 0 | 1, msgId: string, part: Extract<Part, { k: 'perm' }>, allow: boolean) => {
    api.answerPermission(part.runId, part.requestId, allow)
    update((s) => mapPane(s, convId, idx, (p) => mapMsg(p, msgId, (m) => ({ ...m,
      parts: m.parts.map((x) => (x.k === 'perm' && x.requestId === part.requestId ? { ...x, state: allow ? 'allowed' : 'denied' } : x)) }))))
    setRt(paneKey(convId, idx), { status: 'tool' })
  }, [update, setRt])

  const appMsg = useCallback((convId: string, idx: 0 | 1, parts: Part[], error?: string) =>
    appendMsg(convId, idx, { id: uid(), from: 'app', ts: Date.now(), parts, status: error ? 'error' : 'done', error: error ? { message: error } : undefined }), [appendMsg])

  /** Grava uma tarefa da conversa (por id), sem tocar nas outras. */
  const putTask = useCallback((convId: string, task: TeamTask) =>
    update((s) => mapConv(s, convId, (c) => ({ ...c, tasks: (c.tasks ?? []).some((x) => x.id === task.id) ? c.tasks!.map((x) => (x.id === task.id ? task : x)) : [...(c.tasks ?? []), task] }))), [update])

  /**
   * Roda o teste do projeto pelo processo principal, na pasta e com a configuração congeladas para a tarefa.
   * O resultado é um fato do executor (origem host) ligado à revisão; também vira um evento na Atividade.
   */
  const runCheck = useCallback(async (convId: string, idx: 0 | 1, f: { command: string; timeoutSec: number; authId?: string; cwd: string; connectionId: string; base?: Snapshot; expect?: string; deadlineAt?: number }, revision: number, later = false): Promise<CheckRecord> => {
    const connection = stateRef.current?.connections.find((c) => c.id === f.connectionId)
    const k = paneKey(convId, idx)
    let r: CheckRunResult
    let expired = false
    if (!connection || connection.kind !== 'local' || api.platform !== 'win32') r = { status: 'not_run', reason: 'unsupported' }
    else if (!f.authId) r = { status: 'not_run', reason: 'not_authorized' }
    // POST-004: o prazo cobre preparo e leitura do candidato; acabou antes do pedido, nenhum processo é pedido ao main.
    else if (f.deadlineAt !== undefined && Date.now() >= f.deadlineAt) r = { status: 'unknown', reason: 'deadline', detail: t('o tempo total da tarefa acabou antes de o teste começar') }
    else {
      setRt(k, { status: 'tool' })
      const sid = uid(); shellRuns.current[convId] = sid
      // Com a foto da tarefa, o teste fica preso ao candidato entregue (o processo principal confere antes e depois).
      // POST-004: o teste leva o prazo da tarefa (absoluto, o main recalcula o saldo logo antes de começar o processo)
      // e o main usa o menor entre esse e o tempo do teste. O comando vai junto: o main recusa autorização de outro.
      const deadlineMs = f.deadlineAt !== undefined ? Math.max(1, Math.round(f.deadlineAt - Date.now())) : undefined
      try { r = (await api.checkRun({ authId: f.authId, command: f.command, cwd: f.cwd, stopId: sid, base: f.base, expect: f.expect, ...(deadlineMs ? { deadlineMs, deadlineAt: f.deadlineAt } : {}) })) ?? { status: 'unknown', reason: 'error' } }
      catch (e: any) { r = { status: 'unknown', reason: 'error', detail: String(e?.message ?? e) } }
      finally { if (shellRuns.current[convId] === sid) delete shellRuns.current[convId]; setRt(k, { status: 'idle' }) }
      // Cortado pelo prazo da tarefa: não é veredito do teste (nem falha nem tempo do teste), é o orçamento.
      if (r.deadline) r = { ...r, status: 'unknown', reason: 'deadline' }
      // Voltou depois do prazo: o resultado fica no recibo, marcado como expirado (não cumpre o teste).
      else if (f.deadlineAt !== undefined && Date.now() >= f.deadlineAt && (r.status === 'passed' || r.status === 'failed' || r.status === 'timed_out' || r.status === 'cancelled')) expired = true
    }
    const rec: CheckRecord = { status: r.status, reason: r.reason, origin: 'host', revision, command: r.command ?? f.command, cwd: r.cwd ?? f.cwd, timeoutSec: r.timeoutSec ?? f.timeoutSec,
      exitCode: r.exitCode, durationMs: r.durationMs, output: r.output, detail: r.detail, later: later || undefined, candidate: r.candidate, ...(expired ? { expired: true } : {}),
      ...(r.scope ? { scope: r.scope } : {}), at: Date.now() }
    const scopeNote = checkScopeText(rec)
    appMsg(convId, idx, [{ k: 'check', ok: rec.status === 'passed' ? true : vetoes(rec) ? false : undefined, durationMs: rec.durationMs ?? 0, title: checkTitle(rec),
      output: [scopeNote, rec.output ?? rec.detail ?? ''].filter(Boolean).join('\n') }])
    return rec
  }, [stateRef, setRt, appMsg])

  // ---------- Tarefa como eventos (E5 · T20) ----------
  // Cada mudança da tarefa é um evento aplicado por applyTaskEvent (as mesmas regras do processo principal e dos
  // testes). Este mapa guarda a projeção mais nova de cada tarefa tocada nesta tela; o estado do app recebe a projeção
  // a cada evento. Os eventos ficam numa lista por tarefa, para refazer a tarefa fora do React (replay).
  const tasks = useRef(new Map<string, TeamTask>())
  const taskLog = useRef(new Map<string, TaskEvent[]>())
  const findTask = (convId: string, taskId: string) =>
    tasks.current.get(taskId) ?? stateRef.current?.conversations.find((c) => c.id === convId)?.tasks?.find((x) => x.id === taskId)
  /** Aplica um evento à tarefa e grava a projeção. Recusa não muda nada e volta com o motivo. */
  const emit = (convId: string, taskId: string, body: TaskEventBody): Applied => {
    const cur = body.type === 'start' ? undefined : findTask(convId, taskId)
    const ev = nextEvent(cur, taskId, body, Date.now())
    const r = applyTaskEvent(cur, ev)
    if (!r.ok) {
      if (r.problem !== 'duplicate') console.warn(`[volitt] evento da tarefa recusado: ${body.type} (${r.problem})`)
      return r
    }
    tasks.current.set(taskId, r.task!)
    const log = taskLog.current.get(taskId) ?? []
    log.push(ev)
    taskLog.current.set(taskId, log)
    putTask(convId, r.task!)
    // Cópia no processo principal (E5 · T23): se a tela recarregar antes de gravar, a nova recebe a mais recente.
    Promise.resolve(api.taskPut(convId, r.task!)).catch(() => {})
    return r
  }
  const emitRef = useRef(emit)
  emitRef.current = emit
  /** Conferências do candidato, segundas opiniões e testes depois da entrega em andamento (um clique repetido não abre outro). */
  const busyTasks = useRef(new Set<string>())
  /** Reconferência da pasta ao abrir a conversa, por tarefa: um clique feito durante ela espera e termina depois. */
  const rechecks = useRef(new Map<string, Promise<void>>())
  // Segundas opiniões em andamento (o cartão mostra a espera).
  const [opinions, setOpinions] = useState<Record<string, true>>({})

  /** Outra conversa já roda um ciclo na mesma pasta de escrita: o ciclo dela, se houver. */
  const folderBusy = (convId: string, folder: string) =>
    folder ? [...teamRuns.current].find(([id, r]) => id !== convId && r.folder && overlaps(r.folder, folder))?.[1] : undefined

  /** Fluxo em Equipe: coordenar → implementar → testar → revisar, com novas tentativas. Solo: implementar → testar → você confere. */
  const runTeam = (convId: string, goal: string, attachments?: string[]): Promise<TeamStart> => {
    // Reserva antes do primeiro await: um segundo início nunca abre outro ciclo na mesma conversa.
    const cur = teamRuns.current.get(convId)
    if (cur) {
      if (cur.goal.trim() === goal.trim()) return Promise.resolve({ status: 'running', taskId: cur.taskId })
      // Outro objetivo durante a execução: a fila que já existe (vai para a coordenadora na próxima etapa).
      const conv = stateRef.current?.conversations.find((c) => c.id === convId)
      if (conv) send(convId, conv.coordinator, goal, { share: true, attachments })
      return Promise.resolve({ status: 'queued', taskId: cur.taskId })
    }
    // Outra conversa já roda a Equipe na mesma pasta de escrita: recusa antes de qualquer chamada (T15). O objetivo
    // fica na conversa, para reenviar depois; o processo principal ainda trava uma escritora por pasta (E3 · T13).
    const conv = stateRef.current?.conversations.find((c) => c.id === convId)
    const folder = conv ? writerFolder(conv) : ''
    const other = folderBusy(convId, folder)
    if (conv && other) {
      const ci = conv.coordinator
      appendMsg(convId, ci, { id: uid(), from: 'user', ...agentTag(stateRef.current, conv, ci), ts: Date.now(), parts: [{ k: 'text', text: goal }], files: attachments })
      const why = t('Outra conversa já está rodando a Equipe nesta pasta. Espere ela terminar ou separe uma branch para a implementadora; o objetivo ficou aqui para reenviar.')
      appMsg(convId, ci, [{ k: 'text', text: why }], why)
      return Promise.resolve({ status: 'busy', taskId: other.taskId })
    }
    const run: TeamRun = { taskId: uid(), goal, cancelled: false, folder }
    teamRuns.current.set(convId, run)
    setTeam((t) => ({ ...t, [convId]: { phase: conv?.autoReview === false ? 'Implementando' : 'Coordenando', round: 0 } }))
    return (async () => {
      try {
        // Um lado ainda respondendo uma mensagem anterior: a Equipe começa quando ele terminar (Parar cancela a espera).
        while (([0, 1] as const).some((i) => runIds.current[paneKey(convId, i)])) await new Promise((r) => setTimeout(r, 300))
        if (run.cancelled) { setTeam((t) => { const n = { ...t }; delete n[convId]; return n }); return { status: 'started' as const, taskId: run.taskId } }
        await runTeamLoop(convId, run, attachments)
      } finally {
        // Libera uma vez, em qualquer fim (concluída, pendente, cancelada ou erro).
        if (teamRuns.current.get(convId) === run) teamRuns.current.delete(convId)
        for (const i of [0, 1] as const) flushQueued(convId, i)
      }
      return { status: 'started' as const, taskId: run.taskId }
    })()
  }

  /**
   * Contexto de um ciclo numa conversa: nomes e papéis do início, acesso da coordenadora pela matriz, e os passos com
   * efeito (chamada com orçamento, teste, parada). `step` aplica um evento à tarefa do ciclo; recusado, nada muda.
   */
  const cycle = (convId: string, run: TeamRun, pre: { access: ReviewAccess; bind: TaskBinding }, initial?: TeamTask) => {
    const s0 = stateRef.current!
    const conv0 = s0.conversations.find((c) => c.id === convId)!
    const profile = s0.profiles.find((p) => p.id === conv0.profileId)
    const ci = conv0.coordinator, ii = (1 - ci) as 0 | 1
    const name = (i: 0 | 1) => s0.agents.find((a) => a.id === conv0.panes[i].agentId)?.name ?? `Agente ${'AB'[i]}`
    // POST-002: o vínculo desta tentativa (papéis, agentes, conexão e pastas), lido antes da decisão de leitura, e o
    // que mudou desde ele (a primeira chamada para se algo mudou enquanto o main decidia).
    const bind = pre.bind
    const moved = () => bindingDrift(bind, stateRef.current?.conversations.find((c) => c.id === convId), stateRef.current?.agents ?? s0.agents)
    // Uma escritora por pasta (E3 · T13): a coordenadora só planeja e revisa sozinha com leitura efetiva comprovada
    // pelo processo principal (POST-003). Sem ela, não roda sozinha: a pessoa confere.
    const access = pre.access
    const ctx = [profile?.instructions && `Instruções do projeto:\n${profile.instructions}`, profile?.criteria && `Critério de conclusão:\n${profile.criteria}`].filter(Boolean).join('\n\n')
    const phase = (p: string, round = 0) => setTeam((t) => ({ ...t, [convId]: { phase: p, round } }))
    const clearPhase = () => setTeam((t) => { const n = { ...t }; delete n[convId]; return n })
    const halt = (reason: string, error = true) => {
      for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: reason }], error ? reason : undefined)
      clearPhase()
    }
    const aborted = () => run.cancelled
    // Os prompts da equipe são fixos em português (o app lê os blocos JSON); em inglês, pede as respostas em inglês.
    const inLang = getLang() === 'en' ? 'Write everything for the user and for the other AI in English.' : ''
    let task = initial as TeamTask
    const helpers0 = helperCalls.current.get(convId) ?? 0, helpersBefore = initial?.helpers ?? 0
    const helpers = () => helpersBefore + (helperCalls.current.get(convId) ?? 0) - helpers0
    /** Aplica um evento à tarefa deste ciclo. Depois de cancelada ou encerrada, nada do ciclo é gravado nela. */
    const step = (body: TaskEventBody) => {
      const r = emit(convId, run.taskId, body)
      if (r.ok) task = r.task!
      return r.ok
    }
    /** Fim com cartão: a tarefa (já gravada) aparece na conversa e a memória do projeto recebe um resumo local. */
    const card = () => {
      appMsg(convId, ci, [{ k: 'task', taskId: task.id }])
      clearPhase()
      // Memória do projeto: um resumo local da tarefa, sem chamar modelo.
      rememberConversation(convId, taskSummary(task))
    }
    const pend = (reason: TaskReason, note?: string) => { step({ type: 'halt', state: 'pending', reason, note, helpers: helpers() }); card() }
    const cancel = () => { halt(t('Execução em equipe cancelada.'), false); step({ type: 'halt', state: 'cancelled' }) }
    /**
     * POST-002: o destino gravado na tarefa mudou; nada é enviado. Em execução, a parada do ciclo. Antes de a correção
     * pedida pela pessoa ser gravada, a pendência entra sem a rodada a mais (binding_drift).
     */
    const stopMoved = (why: string) => {
      halt(t('Pausado antes de enviar: {why}. Nada foi enviado ao destino novo e as pastas ficam como estão. Para seguir, comece uma tarefa nova com o destino que quiser.', { why }), false)
      if (task.state === 'running') return pend('binding_changed', why)
      if (step({ type: 'binding_drift', revision: task.revision, note: why })) card()
    }
    /**
     * Para o ciclo: cancelado pelo usuário vira aviso. Orçamento ou prazo esgotado, resultado remoto perdido e falha
     * de verdade viram pendência com a última revisão conhecida; nada é reenviado sozinho.
     */
    const stopWith = (r: SendResult & { budget?: 'budget_calls' | 'budget_time'; moved?: string }, who: string) => {
      if (r.stopped || aborted()) return cancel()
      if (r.moved) return stopMoved(r.moved)
      const over = r.budget ?? (r.endedBy === 'deadline' ? 'budget_time' : undefined)
      if (over) {
        const minutes = task.config.teamMinutes ?? Math.round((task.budget?.totalMs ?? 0) / 60_000)
        halt(over === 'budget_calls' ? t('Pausado: o limite de {n} chamadas desta tarefa foi atingido.', { n: task.budget?.maxCalls ?? 0 }) : t('Pausado: o tempo total da tarefa ({min} min) acabou.', { min: minutes }), false)
        return pend(over)
      }
      if (r.bridge) {
        halt(t('Pausado: a comunicação com o processo do app falhou na etapa de {who}. Nada foi reenviado; confira a pasta antes de pedir de novo.', { who }))
        return pend('bridge_failed', r.error)
      }
      if (r.uncertain) {
        halt(t('Pausado: a conexão com {who} caiu e o resultado no servidor é desconhecido. Confira a pasta antes de pedir de novo.', { who }))
        return pend('remote_unknown', r.error)
      }
      halt(`${t('Pausado: {who} não concluiu a etapa.', { who })} ${r.error ?? ''}`.trim())
      pend('agent_failed', r.error)
    }
    /**
     * Grava o registro de uma chamada na tarefa (ordem = quantas já houve). POST-008: o recibo do despacho e o do fim
     * levam o mesmo número; o do fim substitui o primeiro.
     */
    const record = (role: CallRole, round: number, retry: boolean) => {
      let n = 0
      return (c: CallMeta) => {
        n ||= (task.calls?.length ?? 0) + 1
        step({ type: 'call', call: { ...c, n, role, round, ...(retry ? { retry: true } : {}) } })
      }
    }
    /**
     * Chamada de modelo da tarefa: confere o orçamento antes (chamadas e tempo), leva o prazo para o executor e
     * registra o resultado. Modelo indisponível na conta: uma nova tentativa visível com o liberado, se couber.
     */
    const call = async (idx: 0 | 1, role: CallRole, round: number, prompt: string, opts: SendOpts): Promise<SendResult & { budget?: 'budget_calls' | 'budget_time'; moved?: string }> => {
      let retry = false
      for (;;) {
        // POST-002: conferido logo antes do despacho (send lê o painel no mesmo passo síncrono).
        const drift = moved()
        if (drift) return { ok: false, text: '', moved: drift }
        // POST-004: a mesma reserva de toda etapa (o prazo deixa de fora a espera por permissão, taskDeadline).
        const slot = reserveStep(task, 'call', Date.now())
        if (!slot.ok) return { ok: false, text: '', budget: slot.reason }
        const r = await send(convId, idx, prompt, { ...opts, team: true, deadlineAt: slot.deadlineAt, task: { id: run.taskId, role, revision: round }, onCall: record(role, round, retry) })
        if (!r.modelFallback || retry || aborted()) return r
        retry = true
        opts = { ...opts, modelOverride: r.modelFallback, silentUser: true }
      }
    }

    /**
     * Rodadas a partir da próxima revisão da tarefa: implementar → (teste) → (revisão) → decisão pelo contrato. Na tarefa
     * solo e sem revisora autônoma, a rodada fecha sem parecer automático.
     */
    const rounds = async (handoff: Brief, corrections: string[], attachments?: string[]) => {
      const solo = task.mode === 'solo' || !!task.noReviewer
      const config = task.config
      let lastSig = ''
      for (let round = task.revision + 1; round <= roundsAllowed(task); round++) {
        // POST-002: destino mudou desde o início: para antes de abrir a rodada (a revisão anterior fica como está).
        const drift = moved()
        if (drift) return stopWith({ ok: false, text: '', moved: drift }, name(ii))
        // Nova revisão: o parecer e o teste da anterior ficam só no histórico (rounds).
        if (!step({ type: 'round', revision: round })) return
        const brief = formatHandoff(handoff, corrections)
        appMsg(convId, ci, [{ k: 'handoff', dir: 'out', peer: name(ii), title: corrections.length ? t('Correções enviadas (rodada {n})', { n: round }) : t('Tarefa encaminhada'), body: brief }])
        phase('Implementando', round)
        const impl = await call(ii, 'writer', round, [
          `Você é a IMPLEMENTADORA de uma equipe de duas IAs no app Volitt. A coordenadora (${name(ci)}) enviou esta tarefa. Trabalhe na pasta atual.`,
          brief, ctx, inLang,
          WRITER_POLICY,
          'Só se você alterou arquivos ou rodou comandos, acrescente no fim este bloco (o app o lê à parte; ele não conta como parte da resposta pedida):',
          '```report\n{"alteracoes": ["arquivo: o que mudou"], "testes": ["o que rodou e o resultado"], "pendencias": []}\n```'
        ].filter(Boolean).join('\n\n'), { from: 'peer', peer: name(ci), userText: brief, attachments: round === 1 ? attachments : undefined })
        if (!impl.ok || aborted()) return stopWith(impl, name(ii))
        const report = extractBlock(impl.text, 'report')
        const writerReport = { changes: strs(report?.alteracoes), tests: strs(report?.testes), pending: strs(report?.pendencias) }

        // E2: o candidato (tudo o que mudou desde a foto, pelo conteúdo). Sem foto: o diff da pasta, como na E1.
        const cand = task.base ? await captureCandidateOf(task.base) : null
        // Conexão removida no meio do ciclo: nada é lido por ela (nem com a cópia do início).
        const connNow = stateRef.current?.connections.find((c) => c.id === task.connectionId)
        if (!cand && !connNow) {
          const why = t('Conexão removida: escolha outra nas configurações.')
          halt(why)
          return pend('agent_failed', why)
        }
        const diff: DiffInfo = cand ? { ok: cand.ok, text: candidateText(cand), stat: cand.stat, paths: candidatePaths(cand) }
          : await collectDiff(connNow!, task.cwd)
        if (aborted()) return cancel()
        const change = cand ? candidateChange(cand, { tools: impl.tools ?? [], reported: writerReport.changes })
          : observedChange({ gitOk: diff.ok, diff: diff.text, tools: impl.tools ?? [], reported: writerReport.changes })
        const digest = cand?.ok ? cand.digest : undefined
        if (!step({ type: 'delivered', revision: round, change, diffStat: diff.stat || undefined, writerReport, candidate: cand ? summarize(cand) : undefined })) return

        // O teste roda só quando há (ou pode haver) mudança: uma explicação não dispara o comando.
        let check: CheckRecord
        if (!config.command) check = { status: 'not_configured', origin: 'host', revision: round, at: Date.now() }
        else if (change === 'no') check = { status: 'not_run', reason: 'no_change', origin: 'host', revision: round, command: config.command, at: Date.now() }
        else {
          // POST-004: o teste consome o tempo da tarefa; sem tempo, não começa.
          const slot = reserveStep(task, 'check', Date.now())
          if (!slot.ok) return stopWith({ ok: false, text: '', budget: slot.reason }, name(ii))
          phase('Testando', round)
          check = await runCheck(convId, ii, { ...config, cwd: task.cwd, connectionId: task.connectionId, base: task.base, expect: digest, deadlineAt: slot.deadlineAt }, round)
          if (aborted()) return cancel()
        }
        if (!step({ type: 'check', revision: round, check })) return
        // O prazo acabou durante o teste (cortado ou voltou depois): o resultado fica registrado, a tarefa para por tempo.
        const end = taskDeadline(task)
        if (end !== undefined && config.command && change !== 'no' && (check.reason === 'deadline' || check.expired || Date.now() >= end)) return stopWith({ ok: false, text: '', budget: 'budget_time' }, name(ii))
        const testFilesChanged = testFilesIn(diff.paths).length > 0

        if (solo) {
          // Fatos do host: teste que falha volta para a escritora; o resto fica para a pessoa conferir.
          const sig = JSON.stringify([check.status, (check.output ?? '').slice(-1500), cand ? cand.digest : diff.text])
          if (!step({ type: 'decide', revision: round, repeated: sig === lastSig, testFilesChanged, helpers: helpers() })) return
          lastSig = sig
          if (task.state === 'running') { corrections = pendingCorrections(task); continue }
          return card()
        }

        phase('Revisando', round)
        const tools = formatTools(impl.tools ?? [])
        const ran = check.status !== 'not_configured' && !(check.status === 'not_run' && check.reason === 'no_change')
        const refs = artifactRefs(round, { report: !!report, tools: !!tools, check: ran, diff: !!diff.text })
        const evidence = [
          `[impl-r${round}] Resposta final da implementadora:\n${stripBlocks(impl.text).slice(-3000)}`,
          report && `[report-r${round}] Relato estruturado da implementadora (é o que ela diz, não é prova):\n${JSON.stringify(report, null, 2)}`,
          tools && `[tools-r${round}] ${tools}`,
          ran && `[check-r${round}] ${checkEvidence(check)}`,
          diff.text && `[diff-r${round}] ${cand ? 'Alterações desta tarefa desde o início (git, identificadas pelo conteúdo; mudanças anteriores que a tarefa não tocou ficam fora)' : 'Alterações na pasta da implementadora (git, podem incluir mudanças anteriores à tarefa)'}:\n${diff.text}`
        ].filter(Boolean).join('\n\n')
        appMsg(convId, ii, [{ k: 'handoff', dir: 'out', peer: name(ci), title: t('Resultado devolvido para revisão'), body: report ? formatReport(report) : impl.text.slice(-1500) }])
        const review = await call(ci, 'review', round, reviewPrompt({
          head: `Revise o trabalho da implementadora (${name(ii)}) para o objetivo:\n${handoff.objetivo ?? task.goal}`,
          criteria: task.criteria, refs, evidence, inLang, round
        }), { modeOverride: access.ok ? access.mode : undefined, from: 'peer', peer: name(ii), userText: report ? formatReport(report) : t('Resultado da implementação recebido.'), fresh: true })
        if (!review.ok || aborted()) return stopWith(review, name(ci))
        // A revisora só lê: o conteúdo da pasta é lido de novo depois do parecer. Mudou, o parecer não vale (e o ciclo
        // para antes de as mudanças entrarem na conta da escritora).
        const after = cand && task.base ? await captureCandidateOf(task.base) : null
        if (aborted()) return cancel()

        const parsed = parseReview(review.text, { criteria: task.criteria.map((c) => c.id), artifacts: refs })
        const rv: ReviewRecord = { ...parsed, revision: round, by: name(ci), at: Date.now(), candidate: digest }
        if (!step({ type: 'review', revision: round, review: rv })) return
        // Mesma revisão, mesma falha e mesma informação da rodada anterior: parar antes de gastar o saldo.
        // Com candidato, a informação nova é o conteúdo (digest), não o texto do diff.
        const sig = JSON.stringify([parsed.status === 'valid' ? parsed.findings : parsed.problem, check.status, (check.output ?? '').slice(-1500), cand ? cand.digest : diff.text])
        if (!step({ type: 'decide', revision: round, repeated: sig === lastSig, testFilesChanged, helpers: helpers(),
          afterReview: after ? (after.ok ? after.digest : null) : undefined, after: after ? summarize(after) : undefined })) return
        lastSig = sig
        if (task.state === 'running') { corrections = pendingCorrections(task); continue }
        return card()
      }
      pend('round_limit')
    }
    return { conv0, profile, ci, ii, name, access, inLang, ctx, phase, clearPhase, halt, aborted, step, card, cancel, stopWith, stopMoved, call, rounds, moved, task: () => task }
  }

  const runTeamLoop = async (convId: string, run: TeamRun, attachments?: string[]) => {
    const goal = run.goal
    // POST-003: o main decide, antes de qualquer chamada, se a coordenadora planeja e revisa sozinha.
    const s1 = stateRef.current!, conv1 = s1.conversations.find((cv) => cv.id === convId)!
    const pre = { bind: bindingOf(conv1), access: await coordAccess(s1, conv1) }
    if (run.cancelled) { setTeam((t) => { const n = { ...t }; delete n[convId]; return n }); return }
    const c = cycle(convId, run, pre)
    const { conv0, profile, ci, ii, name, access } = c

    // Valores antigos fora da faixa continuam salvos, mas a execução autônoma espera o ajuste (nada é despachado).
    const { config, problems } = readCheckConfig(profile)
    if (problems.length) return c.halt(configProblemText(problems))

    // Tarefa solo (E5 · T22): a pessoa desligou a revisão automática. A coordenadora não planeja nem revisa; a pessoa
    // confere e pode pedir uma segunda opinião no cartão.
    const solo = conv0.autoReview === false
    const reviewer = !solo && access.ok
    // Congela tarefa, tentativa, pasta da implementadora, destino, configuração e orçamento antes do primeiro despacho.
    // Orçamento (E4 · T19): 1 plano + 2 chamadas por rodada (só a escritora, sem revisora: 1 por rodada) e o tempo total
    // do perfil. Nova tentativa de modelo conta e não aumenta o teto.
    // POST-004: a tarefa solo começa com uma chamada (uma rodada); correção depois é ampliação explícita da pessoa.
    const maxRounds = solo ? 1 : config.maxRounds
    const now = Date.now()
    const budget = { maxCalls: reviewer ? 1 + 2 * maxRounds : maxRounds, totalMs: config.teamMinutes * 60_000, deadlineAt: now + config.teamMinutes * 60_000 }
    // Título local (o começo do objetivo): na Equipe, nenhum título por modelo (E4 · T18).
    update((s) => mapConv(s, convId, (cv) => (cv.title === 'Nova conversa' ? { ...cv, title: goal.slice(0, 60), autoTitle: false } : cv)))
    // Uma tarefa nova torna as anteriores em aberto só histórico.
    for (const x of stateRef.current?.conversations.find((cv) => cv.id === convId)?.tasks ?? []) {
      const cur = findTask(convId, x.id)
      if (cur && OPEN_STATES.has(cur.state)) emit(convId, x.id, { type: 'superseded' })
    }
    c.step({ type: 'start', task: {
      id: run.taskId, goal, attempt: 1, createdAt: now, writer: name(ii), reviewer: name(ci), cwd: conv0.panes[ii].cwd ?? conv0.path,
      connectionId: conv0.connectionId, profileId: profile?.id, config: { ...config, maxRounds, authId: config.command ? profile?.checkAuthId : undefined }, budget,
      bind: pre.bind, ...(solo ? { mode: 'solo' as const } : access.ok ? {} : { noReviewer: access.reason })
    } })

    let handoff: Brief
    if (!reviewer) {
      // Sem coordenadora autônoma: a implementadora recebe o objetivo e a pessoa confere a entrega.
      appendMsg(convId, ci, { id: uid(), from: 'user', ...agentTag(s1, conv1, ci), ts: Date.now(), parts: [{ k: 'text', text: goal }], files: attachments })
      const intro = solo
        ? t('Tarefa sem revisão automática: {i} implementa, o teste do projeto roda e você confere. Se quiser, peça uma segunda opinião a {c} no cartão da tarefa.', { c: name(ci), i: name(ii) })
        : t('Equipe sem revisão automática: {c} não planeja nem revisa sozinha ({why}). {i} implementa e você confere a entrega.', { c: name(ci), i: name(ii), why: reviewAccessText((access as { reason: ReviewAccessRefusal }).reason) })
      for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: intro }])
      handoff = { objetivo: goal, instrucoes: [goal], criterios: [] }
    } else {
      for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: t('Equipe: {c} coordena, {i} implementa', { c: name(ci), i: name(ii) }) }])
      c.phase('Coordenando')
      const plan = await c.call(ci, 'plan', 0, [
        `Você é a COORDENADORA E REVISORA de uma equipe de duas IAs no app Volitt. A outra IA (${name(ii)}) é a IMPLEMENTADORA: ela trabalha na pasta do projeto e faz as mudanças. Você não edita arquivos, mas pode lê-los.`,
        `Objetivo do usuário:\n${goal}`, c.ctx, c.inLang,
        'Seja breve. Escreva para a implementadora só o necessário: numa tarefa simples, uma instrução curta basta; detalhe apenas tarefas grandes. Não repita o objetivo nem explique o processo. Termine com este bloco, em JSON válido:',
        '```handoff\n{"objetivo": "...", "instrucoes": ["..."], "criterios": ["como saber que terminou"]}\n```'
      ].filter(Boolean).join('\n\n'), { modeOverride: access.ok ? access.mode : undefined, userText: goal, attachments })
      if (!plan.ok || c.aborted()) return c.stopWith(plan, name(ci))
      handoff = toBrief(extractBlock(plan.text, 'handoff'), goal, plan.text)
    }

    // Critérios com IDs estáveis. O do comando é o único com verificador associado pelo controlador; os demais
    // ficam na conferência humana (o parecer que os cita não cria essa associação).
    const planned = handoff.criterios.slice(0, 20)
    const criteria: Criterion[] = [
      ...(planned.length ? planned : [handoff.objetivo || goal]).map((text, k) => ({ id: `c${k + 1}`, text, source: 'plan' as const })),
      ...(profile?.criteria?.trim() ? [{ id: 'proj', text: profile.criteria.trim(), source: 'project' as const }] : []),
      ...(config.command ? [{ id: 'check', text: `o comando "${config.command}" passa`, source: 'check' as const }] : [])
    ]
    c.step({ type: 'plan', brief: handoff, criteria })

    // E2 (Windows local com git): foto da pasta antes do primeiro despacho à implementadora (a coordenadora só lê).
    // O que a tarefa mudar daqui em diante é identificado pelo conteúdo; o que já estava diferente fica como
    // preexistência. A foto vem depois do plano: a coordenadora ocupada no início mantém a reserva (T15) sem brecha.
    // Sem git ou por SSH: fluxo da E1.
    const conn0 = stateRef.current?.connections.find((x) => x.id === conv0.connectionId)
    if (conn0?.kind === 'local' && api.platform === 'win32') {
      const snap = await Promise.resolve(api.gitSnapshot(c.task().cwd)).catch(() => null)
      if (c.aborted()) return c.cancel()
      if (snap?.ok) c.step({ type: 'base', base: snap })
    }
    // Sem coordenadora: os anexos vão com a primeira mensagem à implementadora (com ela, já foram no plano).
    await c.rounds(handoff, [], reviewer ? undefined : attachments)
  }

  /**
   * Mais uma rodada pedida pela pessoa no cartão (E5 · T21, ação sobre achado): as correções escolhidas voltam para a
   * mesma implementadora, na mesma pasta, com o orçamento de uma rodada. Mesma reserva da Equipe: um ciclo por conversa
   * e por pasta (a pasta da tarefa, não a do painel).
   * Revalidação de POST-002: a continuação usa o vínculo gravado na tarefa (IDs dos agentes, papéis, conexão e pasta),
   * nunca um vínculo novo lido do painel depois da espera. Ele é conferido depois da espera, antes de gravar a rodada a
   * mais, e de novo logo antes do despacho; se algo mudou (antes ou durante a espera), a tarefa fica pendente com o
   * motivo, nada vai ao destino novo e a rodada a mais não é gravada (o cartão segue com as mesmas rodadas, o mesmo
   * orçamento e as mesmas correções). Tarefa gravada antes do vínculo: nada é despachado e a pessoa reconcilia no cartão
   * (reconcileTask).
   */
  const continueTask = (convId: string, taskId: string, chosen: string[]): Promise<TeamStart | null> => {
    const cur = teamRuns.current.get(convId)
    if (cur) return Promise.resolve({ status: 'running', taskId: cur.taskId })
    const s = stateRef.current
    const conv = s?.conversations.find((c) => c.id === convId)
    const task = findTask(convId, taskId)
    if (!s || !conv || !task || !canExtend(task) || busyTasks.current.has(taskId)) return Promise.resolve(null)
    const bound = task.bind
    if (!bound) {
      const why = t('Esta tarefa foi gravada por uma versão anterior e não guarda a identidade da implementadora. Nada foi enviado. Confira os papéis e a pasta e use "Vincular esta tarefa" no cartão antes de pedir a correção, ou comece uma tarefa nova.')
      appMsg(convId, conv.coordinator, [{ k: 'text', text: why }], why)
      return Promise.resolve(null)
    }
    const folder = bindingFolder(bound)
    const other = folderBusy(convId, folder)
    if (other) {
      const why = t('Outra conversa já está rodando a Equipe nesta pasta. Espere ela terminar ou separe uma branch para a implementadora; o objetivo ficou aqui para reenviar.')
      appMsg(convId, conv.coordinator, [{ k: 'text', text: why }], why)
      return Promise.resolve({ status: 'busy', taskId: other.taskId })
    }
    const run: TeamRun = { taskId, goal: task.goal, cancelled: false, folder }
    teamRuns.current.set(convId, run)
    setTeam((x) => ({ ...x, [convId]: { phase: 'Implementando', round: task.revision + 1 } }))
    return (async () => {
      try {
        while (([0, 1] as const).some((i) => runIds.current[paneKey(convId, i)])) await new Promise((r) => setTimeout(r, 300))
        const s1 = stateRef.current!, conv1 = s1.conversations.find((cv) => cv.id === convId)!
        // O vínculo é o da tarefa; a decisão de leitura é refeita (só consulta o main, nada é despachado).
        const pre = { bind: bound, access: await coordAccess(s1, conv1) }
        const c = cycle(convId, run, pre, findTask(convId, taskId))
        // Vínculo conferido antes de gravar a rodada a mais: mudou, nada é gravado nem enviado. Daqui até o despacho tudo
        // corre no mesmo passo síncrono, e a rodada e a chamada conferem de novo (moved).
        const drift = run.cancelled ? undefined : c.moved()
        if (drift) { c.stopMoved(drift); return { status: 'started' as const, taskId } }
        if (run.cancelled || !c.step({ type: 'extend', revision: task.revision, corrections: chosen })) { c.clearPhase(); return { status: 'started' as const, taskId } }
        const corrections = pendingCorrections(c.task())
        for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: t('Você pediu mais uma rodada: {n} correção(ões) para {i}.', { n: corrections.length, i: c.task().writer }) }])
        // A rodada confere o vínculo antes de abrir e a chamada, logo antes do despacho (moved).
        await c.rounds(c.task().brief ?? { objetivo: task.goal, instrucoes: [task.goal], criterios: [] }, corrections)
      } finally {
        if (teamRuns.current.get(convId) === run) teamRuns.current.delete(convId)
        for (const i of [0, 1] as const) flushQueued(convId, i)
      }
      return { status: 'started' as const, taskId }
    })()
  }

  /**
   * Reconciliação de uma tarefa gravada antes do vínculo (revalidação de POST-002): a pessoa confere no cartão que a
   * implementadora, a pasta e a conexão atuais são as do registro da tarefa. Só então o vínculo entra (evento bind) e a
   * correção pode ser pedida. Qualquer diferença recusa: a tarefa nova é o caminho. O histórico fica como está.
   */
  const reconcileTask = useCallback((convId: string, taskId: string): boolean => {
    const s = stateRef.current
    const conv = s?.conversations.find((c) => c.id === convId)
    const task = findTask(convId, taskId)
    if (!s || !conv || !task || task.bind || teamRuns.current.has(convId) || busyTasks.current.has(taskId)) return false
    const b = bindingOf(conv), ii = 1 - b.coordinator
    const name = (id: string) => s.agents.find((a) => a.id === id)?.name
    const same = conv.connectionId === task.connectionId && folderKey(b.cwds[ii]) === folderKey(task.cwd) && name(b.agents[ii]) === task.writer
      && (task.mode === 'solo' || !!task.noReviewer || name(b.agents[b.coordinator]) === task.reviewer)
    if (!same || !emitRef.current(convId, taskId, { type: 'bind', bind: b }).ok) {
      const why = t('Não deu para vincular: a implementadora, a pasta ou a conexão atuais não são as do registro desta tarefa. Para corrigir, comece uma tarefa nova.')
      appMsg(convId, conv.coordinator, [{ k: 'text', text: why }], why)
      return false
    }
    return true
  }, [stateRef]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Segunda opinião (E5 · T22): a pessoa pede, no cartão, que a coordenadora confira a revisão entregue numa sessão
   * nova, só leitura pela matriz de permissões. Ela recebe objetivo, critérios e as evidências da revisão atual; o
   * parecer é registrado para a versão que ela leu e deixa de valer se a pasta mudar. É opinião: não fecha nada sozinha.
   * changed: a pasta mudou desde a entrega (o cartão passa a mostrar a versão atual; nada foi perguntado).
   */
  const askOpinion = useCallback(async (convId: string, taskId: string, extend = false): Promise<'done' | 'changed' | 'failed' | 'refused' | 'budget' | null> => {
    const s = stateRef.current
    const conv = s?.conversations.find((c) => c.id === convId)
    const task = findTask(convId, taskId)
    if (!s || !conv || !task || teamRuns.current.has(convId) || busyTasks.current.has(taskId) || !canAskOpinion(task)) return null
    const ci = conv.coordinator
    const agent = s.agents.find((a) => a.id === conv.panes[ci].agentId)
    const conn = s.connections.find((c) => c.id === task.connectionId)
    if (!agent || !conn || conv.connectionId !== task.connectionId) return null
    busyTasks.current.add(taskId)
    setOpinions((x) => ({ ...x, [taskId]: true }))
    try {
      // POST-003: a segunda opinião também só existe com leitura efetiva comprovada pelo main; sem ela, a pessoa confere.
      const access = await coordAccess(s, conv)
      if (!access.ok) return 'refused'
      // E2: a opinião é sobre o que está na pasta agora. Se mudou desde a entrega, a tarefa passa a apontar para a
      // versão atual (pendente) e o próximo pedido é sobre ela.
      const cand = task.base ? await captureCandidateOf(task.base) : null
      const t0 = findTask(convId, taskId)!
      if (cand && t0.candidate?.ok && (!cand.ok || cand.digest !== t0.candidate.digest)) {
        emitRef.current(convId, taskId, { type: 'candidate', revision: t0.revision, candidate: summarize(cand) })
        return 'changed'
      }
      // POST-004: a mesma reserva das chamadas da tarefa. Sem saldo, só com a ampliação explícita da pessoa (gravada antes).
      let slot = reserveStep(t0, 'call', Date.now())
      if (!slot.ok) {
        if (!extend || !emitRef.current(convId, taskId, { type: 'grant', revision: t0.revision, purpose: 'opinion' }).ok) return 'budget'
        slot = reserveStep(findTask(convId, taskId)!, 'call', Date.now())
        if (!slot.ok) return 'budget'
      }
      const rev = t0.revision
      const diff = cand ? { text: candidateText(cand) } : await collectDiff(conn, t0.cwd)
      const ran = !!t0.check && t0.check.status !== 'not_configured' && !(t0.check.status === 'not_run' && t0.check.reason === 'no_change')
      const report = t0.writerReport?.changes.length || t0.writerReport?.tests.length
        ? { alteracoes: t0.writerReport.changes, testes: t0.writerReport.tests, pendencias: t0.writerReport.pending } : null
      const refs = [report && `report-r${rev}`, ran && `check-r${rev}`, diff.text && `diff-r${rev}`].filter(Boolean) as string[]
      const evidence = [
        report && `[report-r${rev}] Relato estruturado da implementadora (é o que ela diz, não é prova):\n${JSON.stringify(report, null, 2)}`,
        ran && `[check-r${rev}] ${checkEvidence(t0.check!)}`,
        diff.text && `[diff-r${rev}] ${cand ? 'Alterações desta tarefa desde o início (git, identificadas pelo conteúdo; mudanças anteriores que a tarefa não tocou ficam fora)' : 'Alterações na pasta da implementadora (git, podem incluir mudanças anteriores à tarefa)'}:\n${diff.text}`
      ].filter(Boolean).join('\n\n')
      const inLang = getLang() === 'en' ? 'Write everything for the user and for the other AI in English.' : ''
      const r = await send(convId, ci, reviewPrompt({
        head: `A pessoa pediu uma SEGUNDA OPINIÃO sobre o trabalho de ${t0.writer} no app Volitt. Você só lê: não edite arquivos nem rode comandos que mudem a pasta. Objetivo do usuário:\n${t0.brief?.objetivo ?? t0.goal}`,
        criteria: t0.criteria, refs, evidence: evidence || '(sem alterações registradas nesta rodada)', inLang, round: rev
      }), { modeOverride: access.mode, fresh: true, team: true, from: 'peer', peer: t0.writer, userText: t('Segunda opinião pedida sobre a rodada {n}.', { n: rev }), task: { id: taskId, role: 'review', revision: rev }, deadlineAt: slot.deadlineAt,
        onCall: ((n = 0) => (c: CallMeta) => {
          n ||= (findTask(convId, taskId)?.calls?.length ?? 0) + 1
          emitRef.current(convId, taskId, { type: 'call', call: { ...c, n, role: 'review', round: rev } })
        })() })
      if (!r.ok) return 'failed'
      // Lida de novo depois do parecer: se a pasta mudou enquanto ela lia, o parecer não vale para a versão atual.
      const after = cand && t0.base ? await captureCandidateOf(t0.base) : null
      const parsed = parseReview(r.text, { criteria: t0.criteria.map((c) => c.id), artifacts: refs })
      const rv: ReviewRecord = { ...parsed, revision: rev, by: agent.name, at: Date.now(), candidate: cand?.ok ? cand.digest : undefined, requested: true }
      const applied = emitRef.current(convId, taskId, { type: 'opinion', revision: rev, review: rv, afterReview: after ? (after.ok ? after.digest : null) : undefined, after: after ? summarize(after) : undefined })
      if (applied.ok) appMsg(convId, ci, [{ k: 'task', taskId }])
      return applied.ok ? 'done' : null
    } finally {
      busyTasks.current.delete(taskId)
      setOpinions((x) => { const n = { ...x }; delete n[taskId]; return n })
    }
  }, [stateRef, send, appMsg]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Confirmar manualmente: uma única vez, para a revisão mostrada no cartão; clique repetido ou antigo não muda nada.
   * Com candidato (E2), confere antes se a pasta ainda é o que foi entregue. Se mudou, a tarefa fica pendente com o
   * motivo e passa a apontar para a versão atual: o próximo clique é a decisão explícita sobre essa versão.
   */
  const confirm = useCallback(async (convId: string, taskId: string, shownRevision: number): Promise<'confirmed' | 'changed' | null> => {
    // Clique durante a reconferência da pasta ao abrir a conversa: espera a leitura e termina a ação depois dela. Se a
    // leitura achou outra versão, nada é confirmado e o cartão mostra a atual.
    const reading = rechecks.current.get(taskId)
    if (reading) {
      const shown = findTask(convId, taskId)?.candidate
      await reading
      const now = findTask(convId, taskId)?.candidate
      if (shown?.ok && now?.ok && now.digest !== shown.digest) return 'changed'
    }
    const task = findTask(convId, taskId)
    if (!task || busyTasks.current.has(taskId)) return null
    let now: Candidate | undefined
    if (task.base && shownRevision === task.revision && canConfirm(task)) {
      busyTasks.current.add(taskId)
      try { now = await captureCandidateOf(task.base) } finally { busyTasks.current.delete(taskId) }
    }
    const cur = findTask(convId, taskId)
    if (!cur || cur.revision !== shownRevision || !canConfirm(cur)) return null
    if (now && cur.candidate?.ok && (!now.ok || now.digest !== cur.candidate.digest)) {
      return emitRef.current(convId, taskId, { type: 'candidate', revision: cur.revision, candidate: summarize(now) }).ok ? 'changed' : null
    }
    return emitRef.current(convId, taskId, { type: 'confirm', revision: shownRevision, candidate: now?.ok ? now.digest : undefined }).ok ? 'confirmed' : null
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Rodar o teste depois da entrega (o usuário acabou de configurar ou quer repetir um resultado desconhecido).
   * Revalidação de POST-001: roda o comando que a tarefa exige, com a autorização desse comando (taskCheckAuth). O
   * comando que o perfil usa agora, se for outro, não roda em nome da tarefa: trocar é decisão registrada (adoptCheck).
   */
  const runTaskCheck = useCallback(async (convId: string, taskId: string, extend = false): Promise<'budget' | undefined> => {
    const reading = rechecks.current.get(taskId)
    if (reading) await reading
    const s = stateRef.current
    const conv = s?.conversations.find((c) => c.id === convId)
    const task = findTask(convId, taskId)
    if (!s || !conv || !task || teamRuns.current.has(convId) || shellRuns.current[convId] || !checkable(task) || busyTasks.current.has(taskId)) return
    const need = taskCheckAuth(task, s.profiles.find((p) => p.id === task.profileId))
    if (!need.command) return
    // POST-004: o teste depois da entrega também consome o tempo da tarefa. Sem tempo, só com a ampliação explícita.
    let slot = reserveStep(task, 'check', Date.now())
    if (!slot.ok) {
      if (!extend || !emitRef.current(convId, taskId, { type: 'grant', revision: task.revision, purpose: 'check' }).ok) return 'budget'
      slot = reserveStep(findTask(convId, taskId)!, 'check', Date.now())
      if (!slot.ok) return 'budget'
    }
    setLaterChecks((x) => ({ ...x, [taskId]: true }))
    busyTasks.current.add(taskId)
    try {
      const idx = (1 - conv.coordinator) as 0 | 1
      // E2: o teste roda no candidato atual. Se a pasta mudou desde a entrega, a tarefa passa a apontar para ele
      // (pendente, com o parecer anterior só como histórico) e o teste é a verificação independente dessa versão.
      // POST-004: o prazo reservado acima cobre esta leitura; runCheck confere o saldo de novo antes de pedir o teste.
      let expect: string | undefined
      if (task.base) {
        const now = await captureCandidateOf(task.base)
        const cur = findTask(convId, taskId)
        if (cur && cur.revision === task.revision && cur.candidate?.ok && (!now.ok || now.digest !== cur.candidate.digest)) {
          emitRef.current(convId, taskId, { type: 'candidate', revision: cur.revision, candidate: summarize(now) })
        }
        expect = now.ok ? now.digest : undefined
      }
      const rec = await runCheck(convId, idx, { command: need.command, timeoutSec: task.config.timeoutSec, authId: need.authId, cwd: task.cwd, connectionId: task.connectionId, base: task.base, expect, deadlineAt: slot.deadlineAt }, task.revision, true)
      const cur = findTask(convId, taskId)
      if (cur && cur.revision === task.revision && checkable(cur)) emitRef.current(convId, taskId, { type: 'later_check', revision: cur.revision, check: rec })
    } finally {
      busyTasks.current.delete(taskId)
      setLaterChecks((x) => { const n = { ...x }; delete n[taskId]; return n })
    }
  }, [stateRef, runCheck])

  /**
   * Troca do teste exigido pela tarefa para o que o perfil usa agora (revalidação de POST-001): decisão da pessoa no
   * cartão, gravada na tarefa (evento criterion) com de, para e revisão. Não roda nada e não confirma nada: o teste
   * novo ainda precisa passar na versão atual. Sobre um veto, não existe.
   */
  const adoptCheck = useCallback((convId: string, taskId: string): boolean => {
    const s = stateRef.current
    const task = findTask(convId, taskId)
    if (!s || !task || teamRuns.current.has(convId) || busyTasks.current.has(taskId) || !canChangeCriterion(task)) return false
    const other = taskCheckAuth(task, s.profiles.find((p) => p.id === task.profileId)).other
    if (!other) return false
    return emitRef.current(convId, taskId, { type: 'criterion', revision: task.revision, command: other.command, timeoutSec: other.timeoutSec, authId: other.authId }).ok
  }, [stateRef])

  /**
   * Ao abrir a conversa (E2): a última tarefa ainda descreve a pasta? Só leitura no git, nenhum script roda. Mudou:
   * a tarefa em aberto fica pendente com motivo; a confirmada fica marcada como obsoleta. Sem como ler: nada muda.
   * A leitura fica registrada por tarefa (rechecks): um clique em Confirmar ou Rodar teste feito durante ela espera.
   */
  const recheckTask = useCallback(async (convId: string) => {
    const s = stateRef.current
    const last = s?.conversations.find((c) => c.id === convId)?.tasks?.at(-1)
    const task = last && findTask(convId, last.id)
    if (!s || !task?.base || !task.candidate?.ok || teamRuns.current.has(convId) || busyTasks.current.has(task.id)) return
    const seen = task.state === 'confirmed' ? (task.stale ? undefined : task.confirmation?.candidate) : checkable(task) ? task.candidate.digest : undefined
    const conn = s.connections.find((c) => c.id === task.connectionId)
    if (!seen || conn?.kind !== 'local' || api.platform !== 'win32') return
    busyTasks.current.add(task.id)
    const p = (async () => {
      try {
        const now = await captureCandidateOf(task.base!)
        if (!now.ok || now.digest === seen) return
        // Só se nada mudou na tarefa durante a leitura (a sequência é a mesma).
        if ((findTask(convId, task.id)?.seq ?? 0) === (task.seq ?? 0)) emitRef.current(convId, task.id, { type: 'candidate', revision: task.revision, candidate: summarize(now) })
      } finally { busyTasks.current.delete(task.id); rechecks.current.delete(task.id) }
    })()
    rechecks.current.set(task.id, p)
    setRechecking((x) => ({ ...x, [task.id]: true }))
    try { await p } finally { setRechecking((x) => { const n = { ...x }; delete n[task.id]; return n }) }
  }, [stateRef])

  /** Eventos aplicados a uma tarefa nesta tela, em ordem (para refazer a tarefa fora do React). */
  const eventsOf = useCallback((taskId: string) => [...(taskLog.current.get(taskId) ?? [])], [])

  // ---------- Recarga da tela (E5 · T23) ----------
  /** A tela que conduzia a tarefa sumiu: pendente com a última revisão conhecida, com cartão. Nada é reenviado. */
  const lost = (convId: string, taskId: string, delivered?: Extract<TaskEventBody, { type: 'controller_lost' }>['delivered']) => {
    const tk = findTask(convId, taskId)
    if (!tk) return false
    const r = emitRef.current(convId, taskId, { type: 'controller_lost', revision: tk.revision, ...(delivered ? { delivered } : {}) })
    const conv = stateRef.current?.conversations.find((c) => c.id === convId)
    if (r.ok && conv) appMsg(convId, conv.coordinator, [{ k: 'task', taskId }])
    return r.ok
  }

  /**
   * Volta a mostrar uma execução que seguiu no main enquanto a tela recarregava: do ponto em que a resposta salva parou
   * (sequência), com o Parar e as permissões valendo. Quando ela termina, a chamada entra no registro da tarefa e a
   * tarefa fica pendente (controller_lost); se era a implementadora, o que ela mudou é lido do disco (só leitura).
   */
  const reattach = async (info: ActiveRun) => {
    const cut = info.paneKey.lastIndexOf(':')
    const convId = info.paneKey.slice(0, cut), idx = (info.paneKey.slice(cut + 1) === '1' ? 1 : 0) as 0 | 1
    const conv = stateRef.current?.conversations.find((c) => c.id === convId)
    if (!conv) { if (info.done) void api.agentAck(info.runId); return }
    const k = info.paneKey
    const saved = info.msgId ? conv.panes[idx].messages.find((m) => m.id === info.msgId) : undefined
    const replyId = saved?.id ?? uid()
    if (saved) update((st) => mapPane(st, convId, idx, (p) => mapMsg(p, replyId, (m) => ({ ...m, status: 'streaming' }))))
    else appendMsg(convId, idx, { id: replyId, from: 'agent', ...agentTag(stateRef.current, conv, idx), ts: Date.now(), parts: [], status: 'streaming' })
    let last = saved?.runSeq ?? 0
    runIds.current[k] = info.runId
    setRt(k, { status: 'thinking', runId: info.runId, startedAt: info.call?.startedAt ?? Date.now() })
    const t0 = info.task ? findTask(convId, info.task.id) : undefined
    let run: TeamRun | undefined
    if (t0?.state === 'running' && !teamRuns.current.has(convId)) {
      run = { taskId: t0.id, goal: t0.goal, cancelled: false, folder: writerFolder(conv) }
      teamRuns.current.set(convId, run)
      setTeam((x) => ({ ...x, [convId]: { phase: 'Reconectando', round: t0.revision } }))
    }
    const tools = new Map<string, ToolRun>()
    let seenModel: string | undefined, plan: UsageSnapshot['plan'] | undefined, usage: RunUsage | undefined, errKind: string | undefined
    /** Aplica, em ordem e uma vez só, os eventos que a resposta ainda não tem. */
    const apply = (evs: { seq: number; ev: AgentEvent }[], note?: string) => {
      const fresh: AgentEvent[] = []
      for (const e of [...evs].sort((a, b) => a.seq - b.seq)) if (e.seq > last) { fresh.push(e.ev); last = e.seq }
      if (!fresh.length && !note) return
      for (const ev of fresh) {
        if (ev.t === 'session') { seenModel = ev.model ?? seenModel; plan = ev.plan ?? plan }
        if (ev.t === 'usage' && ev.run) usage = ev.run
        if (ev.t === 'error' && ev.kind) errKind = ev.kind
        if (ev.t === 'tool' && ev.id !== '__log') { const o = tools.get(ev.id); tools.set(ev.id, { title: ev.title || o?.title || '', detail: ev.detail ?? o?.detail, output: ev.output ?? o?.output, status: ev.status }) }
      }
      const upTo = last
      update((st) => mapPane(st, convId, idx, (p) => {
        let np = note ? mapMsg(p, replyId, (m) => applyEvent(m, { t: 'log', text: note }, info.runId)) : p
        for (const ev of fresh) {
          np = mapMsg(np, replyId, (m) => applyEvent(m, ev, info.runId))
          // Revisão (sessão nova só para ela) não troca a sessão do painel, como em send.
          if (ev.t === 'session' && info.task?.role !== 'review') np = { ...np, sessionId: ev.sessionId, sessionKey: sessionKey(conv, np) }
        }
        return mapMsg(np, replyId, (m) => ({ ...m, runSeq: upTo }))
      }))
      if (fresh.length) setRuntime((rt) => ({ ...rt, [k]: { ...(rt[k] ?? { status: 'idle' }), status: fresh.reduce((st, ev) => statusFrom(ev, st), rt[k]?.status ?? 'thinking') } }))
    }
    // Eventos ao vivo que chegam antes da resposta do diário esperam por ela (a ordem é pela sequência).
    const result = await new Promise<RunResult>((resolve) => {
      let ready = false, early: { seq: number; ev: AgentEvent }[] = [], endEarly: RunResult | undefined, settled = false
      const settle = (r: RunResult) => { if (!settled) { settled = true; resolve(r) } }
      const onEnd = (r: RunResult) => { if (ready) settle(r); else endEarly = r }
      const gone: RunResult = { ok: false, text: '', uncertain: true, error: t('A execução não está mais disponível.') }
      Promise.resolve(api.agentAttach(info.runId, last, (ev, seq) => { if (ready) apply([{ seq, ev }]); else early.push({ seq, ev }) }, onEnd)).then((att) => {
        if (att) apply([...att.events, ...early], att.gap ? t('Parte da saída se perdeu enquanto a tela recarregava.') : undefined)
        early = []
        ready = true
        const d = att?.done ?? endEarly ?? (att ? undefined : info.done ?? gone)
        if (d) settle(d)
      }, () => { ready = true; settle(gone) })
    })
    api.agentRelease(info.runId)
    update((st) => mapPane(st, convId, idx, (p) => mapMsg(p, replyId, (m) => ({ ...applyEvent(m, { t: 'done', ok: result.ok, stopped: !!result.stopped }, info.runId), doneAt: Date.now() }))))
    if (runIds.current[k] === info.runId) delete runIds.current[k]
    setRt(k, { status: result.ok ? 'done' : result.stopped ? 'idle' : 'error', runId: undefined })
    void Promise.resolve(api.agentAck(info.runId)).catch(() => {})
    try {
      const tk = info.task ? findTask(convId, info.task.id) : undefined
      if (!info.task || !tk || tk.state !== 'running' || tk.revision !== info.task.revision) return
      // POST-008: o recibo gravado no despacho (antes da recarga) recebe o fim; sem ele, um recibo novo.
      const openCall = tk.calls?.at(-1)
      if (info.call) {
        const status: CallStatus = result.ok ? 'ok' : result.stopped ? 'stopped' : result.endedBy === 'deadline' ? 'deadline' : result.uncertain ? 'uncertain' : 'error'
        emitRef.current(convId, tk.id, { type: 'call', call: {
          agentKind: info.call.agentKind, transport: info.call.transport, model: { requested: info.call.model, observed: seenModel ?? null },
          effort: { requested: info.call.effort, observed: null }, auth: plan ?? null, promptHash: info.call.promptHash, promptBytes: info.call.promptBytes,
          outputBytes: bytes(result.text ?? ''), startedAt: info.call.startedAt, durationMs: Math.max(0, (info.endedAt ?? Date.now()) - info.call.startedAt),
          usage: usageOf(info.call.agentKind, usage), status, cause: status === 'ok' || status === 'stopped' ? null : status === 'error' ? (errKind ?? 'other') : status,
          n: openCall?.status === 'started' && openCall.role === info.task.role && openCall.round === info.task.revision ? openCall.n : (tk.calls?.length ?? 0) + 1,
          role: info.task.role, round: info.task.revision } })
      }
      if (result.stopped || run?.cancelled) {
        appMsg(convId, conv.coordinator, [{ k: 'text', text: t('Execução em equipe cancelada.') }])
        emitRef.current(convId, tk.id, { type: 'halt', state: 'cancelled' })
        return
      }
      // A implementadora terminou a revisão: o que mudou vem do disco (foto da tarefa ou diff da pasta), só leitura.
      let delivered: Extract<TaskEventBody, { type: 'controller_lost' }>['delivered']
      const cur = findTask(convId, tk.id)!
      if (info.task.role === 'writer' && result.ok && !cur.delivered && cur.revision > 0) {
        const reported = strs(extractBlock(result.text, 'report')?.alteracoes)
        if (cur.base) {
          const cand = await captureCandidateOf(cur.base)
          delivered = { change: candidateChange(cand, { tools: [...tools.values()], reported }), diffStat: cand.stat || undefined, candidate: summarize(cand) }
        } else {
          const conn = stateRef.current?.connections.find((c) => c.id === cur.connectionId)
          const diff = conn ? await collectDiff(conn, cur.cwd) : null
          if (diff) delivered = { change: observedChange({ gitOk: diff.ok, diff: diff.text, tools: [...tools.values()], reported }), diffStat: diff.stat || undefined }
        }
      }
      lost(convId, tk.id, delivered)
    } finally {
      if (run && teamRuns.current.get(convId) === run) {
        teamRuns.current.delete(convId)
        setTeam((x) => { const n = { ...x }; delete n[convId]; return n })
        for (const i of [0, 1] as const) flushQueued(convId, i)
      } else if (!teamRuns.current.has(convId)) flushQueued(convId, idx)
    }
  }

  /**
   * Depois de recarregar a tela: retoma as execuções que o main ainda guarda e fecha, como pendentes, as tarefas que
   * esta tela conduzia sem chamada em andamento. Sem posse no main (VOLITT_TASK_HOST=0 ou main reiniciado) não há nada
   * a retomar: o estado salvo já marcou como interrompido. Devolve quantas execuções foram retomadas.
   */
  const resume = async (): Promise<number> => {
    let runs: ActiveRun[] | undefined
    try { runs = await api.agentActive() } catch { runs = undefined }
    if (!Array.isArray(runs)) return 0
    const withRun = new Set(runs.map((r) => r.task?.id).filter(Boolean))
    for (const c of stateRef.current?.conversations ?? []) for (const tk of c.tasks ?? []) {
      if (tk.state === 'running' && !withRun.has(tk.id) && teamRuns.current.get(c.id)?.taskId !== tk.id) lost(c.id, tk.id)
    }
    await Promise.all(runs.map((r) => reattach(r)))
    return runs.length
  }

  /** Leitura efetiva da coordenadora da conversa (POST-003), para o cartão mostrar ou não a segunda opinião. */
  const readAccessOf = useCallback(async (convId: string): Promise<ReviewAccess> => {
    const s = stateRef.current, conv = s?.conversations.find((c) => c.id === convId)
    return s && conv ? coordAccess(s, conv) : { ok: false, reason: 'unknown_agent' }
  }, [stateRef])

  return { runtime, team, laterChecks, opinions, rechecking, send, stop, answer, runTeam, runCheck, confirm, runTaskCheck, adoptCheck, recheckTask, continueTask, reconcileTask, askOpinion, readAccessOf, eventsOf, appMsg, resume, countHelper }
}

/** O teste pode rodar depois da entrega enquanto ainda cabe uma decisão sobre a tarefa (nunca sobre um veto). */
export { checkable }

/** Plano da coordenadora → o que a implementadora recebe; bloco ausente ou quebrado: o texto do plano vira a instrução. */
function toBrief(h: any, goal: string, planText: string): Brief {
  if (!h || typeof h !== 'object') return { objetivo: goal, instrucoes: [planText], criterios: [] }
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((v) => typeof v === 'string' && v.trim()) as string[] : [])
  return { objetivo: typeof h.objetivo === 'string' && h.objetivo.trim() ? h.objetivo : goal, instrucoes: list(h.instrucoes), criterios: list(h.criterios) }
}

const strs = (xs: unknown) => (Array.isArray(xs) ? xs.filter((x) => typeof x === 'string' && x.trim()).slice(0, 50).map((x: string) => x.slice(0, 500)) : [])

/** Título do evento do teste na Atividade. */
export function checkTitle(c: CheckRecord) {
  const cmd = c.command ?? ''
  switch (c.status) {
    case 'passed': return t('Teste passou · {cmd}', { cmd })
    case 'failed': return t('Teste falhou (código {code}) · {cmd}', { code: c.exitCode ?? '', cmd })
    case 'timed_out': return t('Teste excedeu {s}s · {cmd}', { s: c.timeoutSec, cmd })
    case 'cancelled': return t('Teste interrompido · {cmd}', { cmd })
    case 'not_run': return t('Teste não rodou: {why}', { why: checkReasonText(c.reason) })
    case 'unknown': return c.reason === 'candidate_changed' ? t('Teste sem conclusão: a pasta mudou durante o teste · {cmd}', { cmd })
      : c.reason === 'deadline' ? t('Teste sem conclusão: o tempo total da tarefa acabou · {cmd}', { cmd }) : t('Resultado do teste desconhecido · {cmd}', { cmd })
    default: return t('Teste não configurado')
  }
}

/**
 * POST-017: o alcance da conferência do verificador, para o usuário. Mudou: o que impediu o teste. Desconhecido: por que
 * não deu para conferir. Ferramentas instaladas: o que o app não confere (o teste roda com elas como estão).
 */
export function checkScopeText(c: CheckRecord): string {
  const s = c.scope
  if (!s) return ''
  const list = (xs: string[]) => xs.slice(0, 6).join(', ') + (xs.length > 6 ? ` (+${xs.length - 6})` : '')
  const out: string[] = []
  if (s.outdated) out.push(t('a autorização é de uma versão anterior do app: abra o projeto e salve para confirmar o comando de novo'))
  if (s.changed?.length) out.push(t('mudou desde a autorização: {list}', { list: list(s.changed) }))
  if (s.unknown?.length) out.push(t('não deu para conferir: {list}', { list: list(s.unknown) }))
  if (s.unchecked.length && !s.changed?.length && !s.unknown?.length && !s.outdated) out.push(t('o app não confere o conteúdo de: {list}', { list: list(s.unchecked) }))
  return out.join('\n')
}

/** Por que o teste não rodou, para o usuário. */
export function checkReasonText(r?: CheckRecord['reason']) {
  switch (r) {
    case 'not_authorized': return t('o comando ainda não foi confirmado neste projeto (abra o projeto e salve)')
    case 'unsupported': return t('o teste automático roda só no Windows local por enquanto')
    case 'destination': return t('a pasta não é a do projeto nem uma branch separada dele')
    case 'script_changed': return t('o script do teste mudou desde que você o confirmou')
    case 'identity_unknown': return t('não deu para conferir qual script o comando roda')
    case 'no_change': return t('nada mudou na pasta')
    case 'candidate_changed': return t('a pasta não era a versão entregue')
    case 'deadline': return t('o tempo total da tarefa acabou durante o teste')
    default: return t('o processo não respondeu')
  }
}

/** Explica o ajuste que o projeto precisa antes de uma nova execução autônoma. */
export function configProblemText(problems: ConfigProblem[]) {
  const parts = problems.map((p) => p.field === 'timeoutSec' ? t('tempo máximo do teste entre 1 e 3.600 segundos (salvo: {v})', { v: String(p.value) })
    : p.field === 'maxRounds' ? t('máximo de rodadas entre 1 e 5 (salvo: {v})', { v: String(p.value) })
    : p.field === 'teamMinutes' ? t('tempo total da tarefa entre 1 e 240 minutos (salvo: {v})', { v: String(p.value) })
      : t('comando de teste em uma linha, com até 1.000 caracteres'))
  return t('Ajuste o projeto antes de rodar a Equipe: {fix}.', { fix: parts.join('; ') })
}

export function extractBlock(text: string, tag: string): any | null {
  const re = new RegExp('```' + tag + '\\s*\\n([\\s\\S]*?)```', 'g')
  let m: RegExpExecArray | null, last: string | null = null
  while ((m = re.exec(text))) last = m[1]
  if (!last) return null
  try { return JSON.parse(last) } catch { return null }
}

/** Remove do texto exibido os blocos de controle que o app já mostra como cartões. */
export const stripBlocks = (t: string) => t.replace(/```(handoff|report|review)\s*\n[\s\S]*?(```|$)/g, '').trim()

export function formatTools(tools: ToolRun[]) {
  const runs = tools.filter((t) => t.title)
  if (!runs.length) return ''
  let out = 'Ferramentas que a implementadora executou nesta rodada (capturadas pelo próprio app a partir do CLI, não resumidas):'
  for (const t of runs) {
    // Só 'done' é sucesso. Ainda 'running' quando a rodada acabou quer dizer que o resultado nunca chegou.
    const label = t.status === 'done' ? 'ok' : t.status === 'error' ? 'falhou' : 'sem resultado'
    const block = `\n\n[${label}] ${t.title}${t.output ? `\nSaída:\n${t.output.slice(-1200)}` : ''}`
    if (out.length + block.length > 8000) { out += '\n\n(… demais execuções omitidas)'; break }
    out += block
  }
  return out
}

const list = (xs: any) => (Array.isArray(xs) && xs.length ? xs.map((x) => `- ${x}`).join('\n') : '')
export function formatHandoff(h: any, corrections: string[]) {
  return [
    `Objetivo: ${h.objetivo ?? ''}`,
    list(h.instrucoes) && `Instruções:\n${list(h.instrucoes)}`,
    list(h.criterios) && `Critérios de conclusão:\n${list(h.criterios)}`,
    corrections.length ? `Correções pedidas na revisão:\n${list(corrections)}` : ''
  ].filter(Boolean).join('\n\n')
}
export function formatReport(r: any) {
  return [list(r.alteracoes) && `${t('Alterações')}:\n${list(r.alteracoes)}`, list(r.testes) && `${t('Testes')}:\n${list(r.testes)}`, list(r.pendencias) && `${t('Pendências')}:\n${list(r.pendencias)}`]
    .filter(Boolean).join('\n\n') || t('Sem detalhes no relatório.')
}

/** Caminho como argumento de comando: aspas simples no sh (SSH e Unix); no cmd do Windows, aspas duplas, recusando % e ". */
export async function gitDiff(s: AppState, convId: string): Promise<string> {
  const conv = s.conversations.find((c) => c.id === convId)!
  const connection = s.connections.find((c) => c.id === conv.connectionId)!
  // A implementadora trabalha na pasta própria dela (worktree), quando tem uma: é lá que estão as mudanças.
  return (await collectDiff(connection, conv.panes[1 - conv.coordinator].cwd ?? conv.path)).text
}

/** Diff da pasta: texto para a revisora, o stat, os caminhos alterados e se o git respondeu (ok = dá para observar). */
export type { DiffInfo } from '../../main/gitdiff'
import type { DiffInfo } from '../../main/gitdiff'

/** Candidato desde a foto (E2). Sem resposta do processo principal: candidato ilegível (a tarefa fica pendente). */
export async function captureCandidateOf(base: Snapshot): Promise<Candidate> {
  let c: Candidate | null | undefined
  try { c = await api.gitCandidate(base) } catch { c = null }
  return c ?? { v: 1, ok: false, error: 'git_error', detail: 'sem resposta', complete: false, attribution: 'none', files: [], preexisting: 0,
    head: null, headMoved: false, indexChanged: false, digest: '', at: Date.now(), stat: '', diff: '', diffTruncated: false }
}

/** Texto do candidato para a revisora: avisos de atribuição, lista de arquivos e o diff (cortado com marca). */
export function candidateText(c: Candidate): string {
  if (!c.ok) return `Não deu para ler as alterações da pasta${c.detail ? ` (${c.detail})` : ''}.`
  const overlap = c.files.filter((f) => f.overlap).map((f) => f.path)
  const cutFiles = c.diffOmitted?.files ?? []
  const notes = [
    // POST-006: cada falta de cobertura com o seu aviso (a foto de antes, a lista de agora e o que o diff não mostra).
    c.baseGap !== undefined && `Atenção: a foto da pasta antes da tarefa ficou incompleta (${c.baseGap}); um arquivo que estava fora dela pode ter mudado ou sido apagado sem aparecer aqui.`,
    !c.complete && (c.detail || c.baseGap === undefined) && `Atenção: lista incompleta${c.detail ? ` (${c.detail})` : ''}.`,
    cutFiles.length && `Atenção: o diff abaixo não traz o conteúdo inteiro destes arquivos: ${cutFiles.slice(0, 20).join(', ')}${cutFiles.length > 20 ? '…' : ''}. Confira-os na pasta.`,
    c.diffOmitted?.cut && 'Atenção: o diff abaixo foi cortado no limite de tamanho; os arquivos da lista que ficaram depois do corte não aparecem nele.',
    c.attribution === 'concurrent' && 'Atenção: o HEAD saiu da linha da base durante a tarefa (troca de branch ou reset); parte disto pode não ser da tarefa.',
    overlap.length && `Atenção: estes arquivos já tinham mudanças antes da tarefa, e o diff mostra as duas juntas: ${overlap.slice(0, 20).join(', ')}${overlap.length > 20 ? '…' : ''}.`,
    c.commits && `Inclui ${c.commits} commit(s) feitos durante a tarefa.`,
    c.files.length && c.preexisting && `${c.preexisting} arquivo(s) que já estavam diferentes antes da tarefa e não foram tocados ficaram de fora.`
  ].filter(Boolean) as string[]
  if (!c.files.length) return notes.join('\n')
  return [...notes, c.stat, '', c.diff].join('\n').trim()
}

/**
 * Alterações na pasta da implementadora, onde não há foto da tarefa (SSH, pasta sem git). O processo principal monta
 * os comandos git (argumentos fixos, sem canal de shell): compara com o HEAD, então arquivos em stage, commits da
 * tarefa e rascunhos anteriores não são separados do que a tarefa fez. No Windows local com git, o candidato (E2,
 * captureCandidateOf) substitui este diff. Sem resposta: git indisponível (ok = false).
 */
export async function collectDiff(connection: Connection, cwd: string): Promise<DiffInfo> {
  try { return (await api.gitDiff(connection, cwd)) ?? { ok: false, text: '', stat: '', paths: [] } }
  catch { return { ok: false, text: '', stat: '', paths: [] } }
}
