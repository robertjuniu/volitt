import { useCallback, useRef, useState } from 'react'
import { capabilitiesFor, modelLabel } from '../../main/adapters'
import type { AgentDef, AgentEvent, CmdResult, Connection, RunResult } from '../../shared/types'
import { getLang, t } from '../../shared/i18n'
import {
  api, mapConv, mapMsg, mapPane, uid, usageKey,
  type AppState, type Conversation, type Msg, type Pane, type PaneCfg, type Part, type Profile
} from './state'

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
const slugEfforts = (s: AppState, agentId: string, model: string) => (model && s.modelEfforts[agentId]?.slug ? s.modelEfforts[agentId].map[model] : undefined)
export function modelId(s: AppState, agentId: string, pane: PaneCfg): string | undefined {
  const v = slugEfforts(s, agentId, pane.model)
  if (!v?.length) return pane.model || undefined
  return `${pane.model}-${v.includes(pane.effort) ? pane.effort : v.includes('medium') ? 'medium' : v[0]}`
}

const textOf = (m: Msg) => m.parts.map((x) => (x.k === 'text' ? x.text : '')).join('\n').trim()

/** Conversa inteira em texto (os dois lados, em ordem), para resumos. */
export function conversationText(s: AppState, c: Conversation) {
  const name = (i: number) => s.agents.find((a) => a.id === c.panes[i].agentId)?.name ?? `Agente ${'AB'[i]}`
  return c.panes.flatMap((p, i) => p.messages.filter((m) => (m.from === 'user' || m.from === 'agent') && textOf(m))
    .map((m) => ({ ts: m.ts, line: m.from === 'user' ? `Usuário para ${name(i)}: ${textOf(m)}` : `${name(i)}: ${textOf(m)}` })))
    .sort((a, b) => a.ts - b.ts).map((x) => x.line).join('\n\n')
}

/** Falas de um lado só (para a troca de agente): o transcript inteiro e as últimas 3, literais. */
export function sideText(s: AppState, c: Conversation, idx: 0 | 1) {
  const name = s.agents.find((a) => a.id === c.panes[idx].agentId)?.name ?? 'Agente'
  const lines = c.panes[idx].messages.filter((m) => (m.from === 'user' || m.from === 'agent') && textOf(m))
    .map((m) => (m.from === 'user' ? `Usuário: ${textOf(m)}` : `${name}: ${textOf(m)}`))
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
    'The user can talk to you, to the other agent, or to both as a Team. In Team mode Volitt runs the loop itself: one agent coordinates and reviews, the other implements, the project test command runs, and the coordinator approves or asks for fixes. You do not need to set that up.',
    `When the user talks to ${other}, Volitt forwards that conversation to you as context before your next message, and the same happens the other way. You cannot message ${other} directly; the user (or Team mode) carries information between you.`,
    prof && `Project: ${prof.name}${prof.instructions ? ` — instructions: ${prof.instructions}` : ''}.`,
    branch ? `You work on your own git worktree and branch (${branch}), separate from ${other}.` : otherBranch ? `${other} works on its own branch (${otherBranch}); you work in the main folder.` : `You and ${other} share the same folder: avoid editing the same files at the same time.`,
    'Do not mention this note unless asked.'
  ].filter(Boolean).join('\n')
  return [
    `Contexto: você está rodando dentro do Volitt, um app de desktop que mostra dois agentes de IA de programação lado a lado. Você é ${me} (lado ${side}); do outro lado está ${other}.`,
    'O usuário pode falar com você, com o outro agente ou com os dois como Equipe. No modo Equipe o próprio Volitt conduz o ciclo: um agente coordena e revisa, o outro implementa, o comando de teste do projeto roda e a coordenadora aprova ou pede correções. Você não precisa montar isso.',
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
export function shareContext(s: AppState, c: Conversation, idx: 0 | 1) {
  const pane = c.panes[idx], other = c.panes[1 - idx]
  const oname = s.agents.find((a) => a.id === other.agentId)?.name ?? 'o outro agente'
  // Uma resposta que terminou depois do último envio deste lado entra de novo, já completa, mesmo tendo começado antes.
  let peer = other.messages.filter((m) => (m.doneAt ?? m.ts) > (pane.peerSeenAt ?? 0) && isSharedMsg(m))
    .map((m) => (m.from === 'user' ? `Usuário para ${oname}: ${textOf(m)}` : `${oname}: ${textOf(m)}`)).join('\n\n')
  if (peer.length > 8000) peer = '…' + peer.slice(-8000)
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
  team?: boolean }

export function useEngine(stateRef: React.MutableRefObject<AppState | null>, update: (fn: (s: AppState) => AppState) => void) {
  const [runtime, setRuntime] = useState<Record<string, Runtime>>({})
  const [team, setTeam] = useState<Record<string, { phase: string; round: number }>>({})
  const cancelled = useRef(new Set<string>())
  // Conversas com o ciclo da Equipe rodando: as mensagens na fila vão junto da próxima etapa, não num turno à parte.
  const teamActive = useRef(new Set<string>())
  const runIds = useRef<Record<string, string>>({})
  // Teste do projeto rodando em cada conversa (id para o Parar conseguir interrompê-lo).
  const shellRuns = useRef<Record<string, string>>({})

  const setRt = useCallback((k: string, r: Partial<Runtime> | null) =>
    setRuntime((rt) => { const n = { ...rt }; if (r === null) delete n[k]; else n[k] = { ...(rt[k] ?? { status: 'idle' }), ...r } as Runtime; return n }), [])

  const appendMsg = useCallback((convId: string, idx: 0 | 1, msg: Msg) =>
    update((s) => mapPane(s, convId, idx, (p) => ({ ...p, messages: [...p.messages, msg] }))), [update])

  /** Envia uma mensagem para um dos painéis e acompanha o streaming. */
  const send = useCallback(async (convId: string, idx: 0 | 1, prompt: string, o: SendOpts = {}): Promise<RunResult & { tools?: ToolRun[] }> => {
    const s = stateRef.current!
    const conv = s.conversations.find((c) => c.id === convId)!
    const pane = conv.panes[idx]
    const agent = s.agents.find((a) => a.id === pane.agentId)
    const connection = s.connections.find((c) => c.id === conv.connectionId)
    const k = paneKey(convId, idx)
    // Agente ocupado: a mensagem do usuário entra na fila e é entregue quando ele terminar o passo atual.
    // Equipe rodando: a mensagem também espera, mesmo com o lado parado entre etapas (teste, diff), para não rodar junto com o ciclo.
    if ((runIds.current[k] || (teamActive.current.has(convId) && !o.team)) && (o.from ?? 'user') === 'user') {
      appendMsg(convId, idx, { id: uid(), from: 'user', ts: Date.now(), parts: [{ k: 'text', text: o.userText ?? prompt }], status: 'queued', files: o.attachments })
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
    const shared = slash ? '' : [intro, pane.handoff && handoffText(pane.handoff), o.share && shareContext(s, conv, idx), notes].filter(Boolean).join('\n\n')
    const full = shared ? `${shared}\n\n${o.from === 'peer' ? 'Mensagem para você:' : 'Mensagem do usuário para você:'}\n${prompt}` : prompt
    if (!slash && (pane.handoff || intro)) update((st) => mapPane(st, convId, idx, (p) => ({ ...p, handoff: undefined, introduced: true })))
    // O contexto compartilhado só conta como visto quando o envio dá certo: se falhar, o próximo envio o leva de novo.
    // A marca sai do mesmo estado `s` que montou o prompt (veja seenMarks), nunca menor que a anterior.
    const seen = seenMarks(s, conv, idx)
    const markSeen = () => { if (o.share && !slash) update((st) => mapPane(st, convId, idx, (p) => ({ ...p,
      peerSeenAt: Math.max(p.peerSeenAt ?? 0, seen.peerSeenAt), memSeenAt: Math.max(p.memSeenAt ?? 0, seen.memSeenAt) }))) }
    if (!o.silentUser) appendMsg(convId, idx, { id: uid(), from: o.from ?? 'user', peer: o.peer, ts: Date.now(), parts: [{ k: 'text', text: o.userText ?? prompt }] })
    const replyId = uid()
    appendMsg(convId, idx, { id: replyId, from: 'agent', ts: Date.now(), parts: [], status: 'streaming' })
    // Primeira mensagem dá nome à conversa.
    update((st) => mapConv(st, convId, (c) => (c.title === 'Nova conversa' && (o.from ?? 'user') === 'user'
      ? { ...c, title: (o.userText ?? prompt).replace(/\s+/g, ' ').slice(0, 60), autoTitle: true } : c)))
    setRt(k, { status: 'thinking', runId, startedAt: Date.now() })

    // Eventos chegam em rajadas; aplicamos uma vez por quadro para a leitura ficar estável.
    // Ferramentas executadas, com a saída real: viram evidência na revisão em equipe.
    const tools = new Map<string, ToolRun>()
    let queue: AgentEvent[] = []
    let frame = 0
    const flush = () => {
      frame = 0
      const evs = queue; queue = []
      if (!evs.length) return
      update((st) => {
        let next = mapPane(st, convId, idx, (p) => {
          let np = p
          for (const ev of evs) {
            np = mapMsg(np, replyId, (m) => applyEvent(m, ev, runId))
            if (ev.t === 'session') np = { ...np, sessionId: ev.sessionId, sessionKey: sk }
            if (ev.t === 'usage' && ev.run?.context) np = { ...np, ctx: { used: ev.run.context, window: ev.run.contextWindow } }
          }
          return np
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

    const res = await api.run({
      runId, paneKey: k, connection, agent, cwd: pane.cwd ?? conv.path, prompt: full, ensureDir: conv.scratch,
      model: o.modelOverride ?? modelId(s, agent.id, pane), effort: slugEfforts(s, agent.id, pane.model) ? undefined : pane.effort || undefined, mode: (o.modeOverride ?? pane.mode) || undefined,
      sessionId: pane.sessionKey === sk ? pane.sessionId : undefined,
      attachments: o.attachments
    }, (ev) => {
      if (ev.t === 'tool' && ev.id !== '__log') {
        const o = tools.get(ev.id)
        tools.set(ev.id, { title: ev.title || o?.title || '', detail: ev.detail ?? o?.detail, output: ev.output ?? o?.output, status: ev.status })
      }
      queue.push(ev)
      if (!frame) frame = requestAnimationFrame(flush)
    })
    // O evento 'done' pode chegar depois da resposta do IPC; garantimos o fim da mensagem aqui.
    queue.push({ t: 'done', ok: res.ok, stopped: !!res.stopped })
    cancelAnimationFrame(frame); flush()
    update((st) => mapPane(st, convId, idx, (p) => mapMsg(p, replyId, (m) => ({ ...m, doneAt: Date.now() }))))
    if (res.ok) markSeen()
    if (runIds.current[k] === runId) delete runIds.current[k]
    // O modelo do config do CLI pode não existir na conta (ex.: Codex com ChatGPT): troca uma vez por um modelo liberado.
    const alt = stateRef.current?.learnedModels[agent.id]?.[0]
    if (!res.ok && !res.stopped && !pane.model && !o.modelOverride && alt && /model_not_found|model is not supported|not in .*catalog|unknown model/i.test(res.error ?? '')) {
      update((st) => mapPane(st, convId, idx, (p) => ({ ...p, model: alt.id, messages: p.messages.filter((m) => m.id !== replyId) })))
      appendMsg(convId, idx, { id: uid(), from: 'app', ts: Date.now(), parts: [{ k: 'text', text: t('Modelo do CLI indisponível na conta. Usando {model}.', { model: alt.label }) }], status: 'done' })
      // A nova tentativa já leva o contexto em `full`; se ela der certo, ele conta como visto.
      const retry = await sendRef.current(convId, idx, full, { ...o, share: false, silentUser: true, modelOverride: alt.id })
      if (retry.ok) markSeen()
      return retry
    }
    setRt(k, { status: res.ok ? 'done' : res.stopped ? 'idle' : 'error', runId: undefined })
    // Primeira resposta: troca o título provisório por um resumo curto (se o usuário não renomeou antes).
    const cv = stateRef.current?.conversations.find((c) => c.id === convId)
    if (res.ok && cv?.profileId) rememberConversation(convId)
    refreshUsage(connection, agent)
    // Codex não diz o contexto no exec: vem do arquivo da sessão (só local).
    const sid = stateRef.current?.conversations.find((c) => c.id === convId)?.panes[idx].sessionId
    if (res.ok && agent.kind === 'codex' && connection.kind === 'local' && sid) api.codexContext(sid).then((r) => {
      if (r) update((st) => mapPane(st, convId, idx, (p) => ({ ...p, ctx: { used: r.context, window: r.contextWindow } })))
    })
    if (!teamActive.current.has(convId)) flushQueued(convId, idx)
    if (res.ok && cv?.autoTitle) {
      const provisional = cv.title
      update((st) => mapConv(st, convId, (c) => ({ ...c, autoTitle: false })))
      api.makeTitle(`Usuário: ${o.userText ?? prompt}\n\nResposta: ${res.text.slice(0, 1500)}`).then((t) => {
        if (t) update((st) => mapConv(st, convId, (c) => (c.title === provisional ? { ...c, title: t } : c)))
      })
    }
    return { ...res, tools: [...tools.values()] }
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

  /** Atualiza o resumo desta conversa na memória do projeto (Claude Haiku, em segundo plano). */
  const rememberConversation = (convId: string) => {
    const c = stateRef.current?.conversations.find((x) => x.id === convId)
    if (!c?.profileId) return
    const transcript = conversationText(stateRef.current!, c).slice(-6000)
    api.makeSummary(transcript).then((summary) => {
      if (summary) update((st) => ({ ...st, profiles: st.profiles.map((p) => (p.id !== c.profileId ? p
        : { ...p, memory: [...(p.memory ?? []).filter((m) => m.convId !== convId), { convId, title: st.conversations.find((x) => x.id === convId)?.title ?? c.title, summary, updatedAt: Date.now() }] })) }))
    })
  }

  const stop = useCallback((convId: string) => {
    cancelled.current.add(convId)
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

  const runCheck = useCallback(async (convId: string, idx: 0 | 1, profile: Profile): Promise<CmdResult> => {
    const s = stateRef.current!
    const conv = s.conversations.find((c) => c.id === convId)!
    const connection = s.connections.find((c) => c.id === conv.connectionId)!
    const k = paneKey(convId, idx)
    setRt(k, { status: 'tool' })
    const sid = uid(); shellRuns.current[convId] = sid
    const r = await api.shell(connection, conv.panes[idx].cwd ?? conv.path, profile.testCommand, profile.testTimeoutSec || 600, undefined, sid)
    if (shellRuns.current[convId] === sid) delete shellRuns.current[convId]
    setRt(k, { status: 'idle' })
    const ok = r.code === 0 && !r.timedOut
    appMsg(convId, idx, [{ k: 'check', ok, durationMs: r.durationMs,
      title: r.timedOut ? t('Teste excedeu {s}s · {cmd}', { s: profile.testTimeoutSec, cmd: profile.testCommand }) : ok ? t('Teste passou · {cmd}', { cmd: profile.testCommand }) : t('Teste falhou (código {code}) · {cmd}', { code: r.code ?? '', cmd: profile.testCommand }),
      output: (r.stdout + (r.stderr ? `\n--- stderr ---\n${r.stderr}` : '')).trim() }])
    return r
  }, [stateRef, setRt, appMsg])

  /** Fluxo em Equipe: coordenar → implementar → testar → revisar, com novas tentativas. */
  const runTeam = async (convId: string, goal: string, attachments?: string[]) => {
    teamActive.current.add(convId)
    cancelled.current.delete(convId)
    setTeam((t) => ({ ...t, [convId]: { phase: 'Coordenando', round: 0 } }))
    try {
      // Um lado ainda respondendo uma mensagem anterior: a Equipe começa quando ele terminar (Parar cancela a espera).
      while (([0, 1] as const).some((i) => runIds.current[paneKey(convId, i)])) await new Promise((r) => setTimeout(r, 300))
      if (cancelled.current.has(convId)) { setTeam((t) => { const n = { ...t }; delete n[convId]; return n }); return }
      await runTeamLoop(convId, goal, attachments)
    } finally {
      teamActive.current.delete(convId)
      for (const i of [0, 1] as const) flushQueued(convId, i)
    }
  }
  const runTeamLoop = async (convId: string, goal: string, attachments?: string[]) => {
    const s0 = stateRef.current!
    const conv0 = s0.conversations.find((c) => c.id === convId)!
    const profile = s0.profiles.find((p) => p.id === conv0.profileId)
    const ci = conv0.coordinator, ii = (1 - ci) as 0 | 1
    const name = (i: 0 | 1) => s0.agents.find((a) => a.id === conv0.panes[i].agentId)?.name ?? `Agente ${'AB'[i]}`
    const coordKind = s0.agents.find((a) => a.id === conv0.panes[ci].agentId)?.kind
    // Um escritor por pasta: a coordenadora trabalha sem poder editar.
    const readOnly = coordKind === 'claude' ? 'dontAsk' : coordKind === 'codex' ? 'read-only' : coordKind === 'gemini' ? 'default'
      : conv0.panes[ci].mode === 'volitt-bypass' ? '' : undefined
    const maxRounds = Math.max(1, profile?.maxRounds || 3)
    const ctx = [profile?.instructions && `Instruções do projeto:\n${profile.instructions}`, profile?.criteria && `Critério de conclusão:\n${profile.criteria}`].filter(Boolean).join('\n\n')
    const phase = (p: string, round = 0) => setTeam((t) => ({ ...t, [convId]: { phase: p, round } }))
    const halt = (reason: string, error = true) => {
      for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: reason }], error ? reason : undefined)
      setTeam((t) => { const n = { ...t }; delete n[convId]; return n })
    }
    const aborted = () => cancelled.current.has(convId)
    const failed = (r: RunResult, who: string) => r.stopped || aborted() ? t('Execução em equipe cancelada.') : `${t('Pausado: {who} não concluiu a etapa.', { who })} ${r.error ?? ''}`.trim()
    /** Para o ciclo: cancelado pelo usuário vira aviso; falha de verdade, erro. */
    const stopWith = (r: RunResult, who: string) => halt(failed(r, who), !(r.stopped || aborted()))
    // Os prompts da equipe são fixos em português (o app lê os blocos JSON); em inglês, pede as respostas em inglês.
    const inLang = getLang() === 'en' ? 'Write everything for the user and for the other AI in English.' : ''

    update((s) => mapConv(s, convId, (c) => ({ ...c, ...(c.title === 'Nova conversa' ? { title: goal.slice(0, 60), autoTitle: true } : {}) })))
    for (const i of [0, 1] as const) appMsg(convId, i, [{ k: 'text', text: t('Equipe: {c} coordena, {i} implementa', { c: name(ci), i: name(ii) }) }])

    phase('Coordenando')
    const plan = await send(convId, ci, [
      `Você é a COORDENADORA E REVISORA de uma equipe de duas IAs no app Volitt. A outra IA (${name(ii)}) é a IMPLEMENTADORA: ela trabalha na pasta do projeto e faz as mudanças. Você não edita arquivos, mas pode lê-los.`,
      `Objetivo do usuário:\n${goal}`, ctx, inLang,
      'Seja breve. Escreva para a implementadora só o necessário: numa tarefa simples, uma instrução curta basta; detalhe apenas tarefas grandes. Não repita o objetivo nem explique o processo. Termine com este bloco, em JSON válido:',
      '```handoff\n{"objetivo": "...", "instrucoes": ["..."], "criterios": ["como saber que terminou"]}\n```'
    ].filter(Boolean).join('\n\n'), { modeOverride: readOnly, userText: goal, attachments, team: true })
    if (!plan.ok || aborted()) return stopWith(plan, name(ci))
    let handoff = extractBlock(plan.text, 'handoff') ?? { objetivo: goal, instrucoes: [plan.text], criterios: [] }

    let corrections: string[] = []
    for (let round = 1; round <= maxRounds; round++) {
      const task = formatHandoff(handoff, corrections)
      appMsg(convId, ci, [{ k: 'handoff', dir: 'out', peer: name(ii), title: corrections.length ? t('Correções enviadas (rodada {n})', { n: round }) : t('Tarefa encaminhada'), body: task }])
      phase('Implementando', round)
      const impl = await send(convId, ii, [
        `Você é a IMPLEMENTADORA de uma equipe de duas IAs no app Volitt. A coordenadora (${name(ci)}) enviou esta tarefa. Trabalhe na pasta atual.`,
        task, ctx, inLang,
        'Execute direto: não crie plano, não peça confirmação e não faça perguntas. Se algo for ambíguo, escolha a opção mais razoável. Responda curto, só com o que a tarefa pede.',
        'Só se você alterou arquivos ou rodou comandos, acrescente no fim este bloco (o app o lê à parte; ele não conta como parte da resposta pedida):',
        '```report\n{"alteracoes": ["arquivo: o que mudou"], "testes": ["o que rodou e o resultado"], "pendencias": []}\n```'
      ].filter(Boolean).join('\n\n'), { from: 'peer', peer: name(ci), userText: task, team: true })
      if (!impl.ok || aborted()) return stopWith(impl, name(ii))
      const report = extractBlock(impl.text, 'report')

      let check: CmdResult | undefined
      if (profile?.testCommand) {
        phase('Testando', round)
        check = await runCheck(convId, ii, profile)
        if (aborted()) return halt(t('Execução em equipe cancelada.'), false)
      }
      const diff = await gitDiff(stateRef.current!, convId)

      phase('Revisando', round)
      const evidence = [
        `Resposta final da implementadora:\n${stripBlocks(impl.text).slice(-3000)}`,
        report && `Relatório estruturado:\n${JSON.stringify(report, null, 2)}`,
        formatTools(impl.tools ?? []),
        check && `Teste configurado (${profile!.testCommand}): ${check.timedOut ? 'excedeu o tempo limite' : `código ${check.code}`}\n${(check.stdout + '\n' + check.stderr).trim().slice(-3000)}`,
        diff && `Alterações na pasta (git):\n${diff}`
      ].filter(Boolean).join('\n\n')
      appMsg(convId, ii, [{ k: 'handoff', dir: 'out', peer: name(ci), title: t('Resultado devolvido para revisão'), body: report ? formatReport(report) : impl.text.slice(-1500) }])
      const review = await send(convId, ci, [
        `Revise o trabalho da implementadora (${name(ii)}) para o objetivo:\n${handoff.objetivo ?? goal}`,
        `Critérios:\n${(handoff.criterios ?? []).map((c: string) => `- ${c}`).join('\n') || '(não definidos)'}`,
        evidence, inLang,
        'As saídas de ferramentas acima foram capturadas pelo app direto do CLI da implementadora: valem como evidência real. Aprove quando o objetivo foi atendido. Peça correção só se o resultado estiver errado ou incompleto; formato, ausência de relatório ou texto a mais nunca são motivo. Seja breve: no máximo 3 frases antes do bloco. Em "decisao", escreva exatamente "aprovado" ou "corrigir", mesmo respondendo em outro idioma. Termine com este bloco, em JSON válido:',
        '```review\n{"decisao": "aprovado" ou "corrigir", "correcoes": ["..."], "evidencias": ["o que comprova a conclusão"]}\n```'
      ].filter(Boolean).join('\n\n'), { modeOverride: readOnly, from: 'peer', peer: name(ii), userText: report ? formatReport(report) : t('Resultado da implementação recebido.'), team: true })
      if (!review.ok || aborted()) return stopWith(review, name(ci))
      const rv = extractBlock(review.text, 'review') ?? { decisao: /\bcorrigir\b/i.test(review.text) ? 'corrigir' : 'aprovado', correcoes: [], evidencias: [] }
      const approved = /^(aprov|approv)/.test(String(rv.decisao).trim().toLowerCase()) && (!check || (check.code === 0 && !check.timedOut))

      if (approved) {
        const summary: Part = { k: 'summary', decision: t('Concluído na rodada {n}', { n: round }), items: [
          { label: t('Decisão de {name}', { name: name(ci) }), values: [String(rv.decisao)] },
          { label: t('Evidências'), values: rv.evidencias ?? [] },
          { label: t('Alterações de {name}', { name: name(ii) }), values: report?.alteracoes ?? [] },
          { label: t('Testes'), values: [...(report?.testes ?? []), ...(check ? [t('{cmd}: código {code}', { cmd: profile!.testCommand, code: check.code ?? '' })] : [])] },
          { label: t('Pendências'), values: report?.pendencias ?? [] }
        ].filter((i) => i.values.length) }
        for (const i of [0, 1] as const) appMsg(convId, i, [summary])
        setTeam((t) => { const n = { ...t }; delete n[convId]; return n })
        return
      }
      corrections = [...(rv.correcoes ?? []), ...(check && check.code !== 0 ? [`O teste "${profile!.testCommand}" falhou (código ${check.code}). Saída final:\n${(check.stdout + check.stderr).slice(-1500)}`] : [])]
      if (!corrections.length) corrections = ['A revisão pediu ajustes sem listar itens: confira a resposta da coordenadora.']
    }
    halt(t('Pausado: limite de {n} rodada(s) atingido sem aprovação. Revise os chats e envie novas instruções.', { n: maxRounds }))
  }

  return { runtime, team, send, stop, answer, runTeam, runCheck, appMsg }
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
const shellArg = (path: string, posix: boolean) =>
  posix ? `'${path.replace(/'/g, `'\\''`)}'` : /["%]/.test(path) ? undefined : `"${path}"`

/** O runShell devolve só o fim de uma saída grande: '…\n' e os últimos 20000 caracteres (tail em exec.ts). */
const CUT = '…\n'
/** Um diff cortado assim começa no meio de um arquivo, sem o cabeçalho que diz qual é: esse trecho sai e um aviso entra no lugar. */
function dropCutStart(out: string, what: string) {
  if (!out.startsWith(CUT)) return out
  const i = out.indexOf('\ndiff --git ')
  return i < 0 ? `(${what}: grande demais, conteúdo omitido)\n` : `(${what}: grande demais, o início foi omitido)\n${out.slice(i + 1)}`
}

export async function gitDiff(s: AppState, convId: string): Promise<string> {
  const conv = s.conversations.find((c) => c.id === convId)!
  const connection = s.connections.find((c) => c.id === conv.connectionId)!
  // A implementadora trabalha na pasta própria dela (worktree), quando tem uma: é lá que estão as mudanças.
  const cwd = conv.panes[1 - conv.coordinator].cwd ?? conv.path
  const sh = (command: string) => api.shell(connection, cwd, command, 20)
  const stat = await sh('git --no-pager diff --stat')
  if (stat.code !== 0) return ''
  // Arquivos novos não aparecem no git diff. O conteúdo deles vem do diff --no-index, sem git add: o índice do usuário fica como está.
  const others = await sh('git -c core.quotePath=false ls-files --others --exclude-standard')
  // Lista cortada no início: a primeira linha é '…' e a segunda, o pedaço de um nome.
  const listCut = others.stdout.startsWith(CUT)
  const news = others.code === 0 ? others.stdout.split('\n').slice(listCut ? 2 : 0).map((l) => l.replace(/\r$/, '')).filter((l) => l.trim()) : []
  if (!stat.stdout.trim() && !news.length) return ''
  let diff = stat.stdout.trim() ? dropCutStart((await sh('git --no-pager diff')).stdout, 'diff dos arquivos rastreados') : ''
  const posix = connection.kind === 'ssh' || api.platform !== 'win32'
  for (const f of news.slice(0, 10)) {
    if (diff.length >= 6000) break
    // Nome entre aspas na saída do git tem caractere de controle, aspas ou barra invertida: fica só na lista.
    const arg = f.startsWith('"') ? undefined : shellArg(f, posix)
    if (arg) diff += (diff && !diff.endsWith('\n') ? '\n' : '') + dropCutStart((await sh(`git --no-pager diff --no-index -- /dev/null ${arg}`)).stdout, `arquivo novo ${f}`)
  }
  const listed = news.length ? `Arquivos novos, fora do git:\n${listCut ? ' (… lista cortada no início)\n' : ''}${news.slice(0, 50).map((f) => ` ${f}`).join('\n')}${news.length > 50 ? `\n (… e mais ${news.length - 50})` : ''}` : ''
  return `${[stat.stdout.trim(), listed].filter(Boolean).join('\n')}\n\n${diff.slice(0, 6000)}`
}
