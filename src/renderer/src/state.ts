import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { modelLabel } from '../../main/adapters'
import type { AgentDef, CliCommand, Connection, Detection, Option, UsageSnapshot } from '../../shared/types'
import type { TeamTask } from '../../shared/acceptance'
import { routesOf, routesSig } from '../../shared/routes'
import type { Api } from '../../preload'

declare global { interface Window { api: Api } }
export const api = window.api

export interface PaneCfg { agentId: string; model: string; effort: string; mode: string }
export type Part =
  | { k: 'text'; text: string }
  | { k: 'thinking'; text: string }
  | { k: 'tool'; id: string; title: string; detail?: string; output?: string; status: 'running' | 'done' | 'error'; images?: string[] }
  | { k: 'perm'; requestId: string; runId: string; title: string; detail?: string; state: 'pending' | 'allowed' | 'denied' }
  | { k: 'handoff'; dir: 'out' | 'in'; peer: string; title: string; body: string }
  /** Evento do teste na Atividade; ok ausente = não rodou ou resultado desconhecido (nem sucesso, nem falha). */
  | { k: 'check'; title: string; ok?: boolean; output: string; durationMs: number }
  /** Cartão de resultado antigo (antes da primeira entrega): fica como histórico, sem virar prova. */
  | { k: 'summary'; decision: string; items: { label: string; values: string[] }[] }
  /** Cartão de uma tarefa da Equipe: desenhado a partir de Conversation.tasks (estado, teste, parecer, conferência). */
  | { k: 'task'; taskId: string }

export interface Msg {
  id: string
  from: 'user' | 'agent' | 'app' | 'peer'
  peer?: string
  /**
   * Agente que estava neste lado quando a fala aconteceu: quem respondeu, ou a quem o usuário falou. Depois de uma troca
   * de agente, o repasse e o contexto compartilhado usam este nome. Falas antigas não têm: vale o agente atual do lado.
   */
  agent?: string
  parts: Part[]
  ts: number
  /** Quando a resposta do agente terminou. O contexto compartilhado usa esse horário, porque o texto muda até o fim. */
  doneAt?: number
  /** queued = mensagem do usuário enviada enquanto o agente trabalhava; entra na próxima vez que ele receber algo. */
  status?: 'streaming' | 'done' | 'error' | 'stopped' | 'queued'
  /** Anexos de uma mensagem na fila (entregues junto com ela). */
  files?: string[]
  error?: { message: string; kind?: string }
  meta?: { model?: string; input?: number; output?: number; costUSD?: number; durationMs?: number }
  /** Último evento da execução já aplicado (E5 · T23): a tela recarregada continua daqui, sem repetir texto. */
  runSeq?: number
}
export interface Pane extends PaneCfg {
  sessionId?: string; sessionKey?: string; messages: Msg[]
  /** Até quando este lado já recebeu o que foi dito do outro lado e a memória do projeto. */
  peerSeenAt?: number; memSeenAt?: number
  /** Troca de agente: o que o anterior fez neste lado, entregue na próxima mensagem ao novo. */
  /** Repasse da troca de agente ou de pasta. POST-018: id da troca; só o resumo pedido para ela é gravado aqui. */
  handoff?: { id?: string; from: string; summary?: string; recent: string; intro?: string }
  /** Este lado já recebeu a apresentação do Volitt nesta sessão. */
  introduced?: boolean
  /** Pasta própria deste lado (git worktree) e a branch dela; sem isso, usa a pasta da conversa. */
  cwd?: string; branch?: string
  /** Ocupação da janela de contexto na última resposta (tokens). */
  ctx?: { used: number; window?: number }
}
export interface Conversation {
  id: string; title: string; connectionId: string; path: string; profileId?: string
  createdAt: number; updatedAt: number; archived?: boolean; pinned?: boolean
  /** Sem pasta escolhida: usa ~/Volitt/conversas/<id>, criada na primeira mensagem. */
  scratch?: boolean
  /** Endereço mostrado na prévia (localhost ou arquivo .html). */
  previewUrl?: string
  /** Abas da prévia (endereços) e a aba ativa. */
  previewTabs?: string[]; previewActive?: number
  /** Título ainda provisório (a primeira mensagem): troca pelo gerado pela IA. */
  autoTitle?: boolean
  /** Origem quando veio de outro app (ex.: codex:<id>), para não importar duas vezes. */
  importedFrom?: string
  panes: [Pane, Pane]; coordinator: 0 | 1; target: 0 | 1 | 'team'
  /**
   * Revisão automática na Equipe (E5 · T22). false = tarefa solo: a implementadora recebe o objetivo, o teste roda e a
   * pessoa confere, podendo pedir uma segunda opinião no cartão. Ausente = como antes (coordenadora planeja e revisa).
   */
  autoReview?: boolean
  /** Tarefas da Equipe: entrega da escritora, resultado do teste, parecer e conferência, cada um com a sua origem. */
  tasks?: TeamTask[]
}
export interface SavedTask { id: string; name: string; goal: string }
export interface Profile {
  id: string; name: string; connectionId: string; path: string
  instructions: string; criteria: string; testCommand: string; testTimeoutSec: number; maxRounds: number
  /** Tempo total de uma tarefa da Equipe, em minutos (E4 · T19). Perfil antigo: sem o campo (vale o padrão, 30). */
  teamMinutes?: number
  /** Autorização do teste no processo principal (comando, tempo, pasta e script que o usuário confirmou ao salvar). */
  checkAuthId?: string
  team: [PaneCfg, PaneCfg]; coordinator: 0 | 1
  /** Legado (E7 · T30): tarefas salvas de versões antigas. Não há tela para elas; ficam guardadas como estavam. */
  tasks?: SavedTask[]
  /** Resumo de cada conversa do projeto, compartilhado só entre as conversas deste projeto. */
  memory?: { convId: string; title: string; summary: string; updatedAt: number }[]
}
export interface Settings {
  theme: 'system' | 'light' | 'dark'; fontSize: number; sidebarOpen: boolean
  /** Visual: o atual ou o de software clássico. */
  skin?: 'moderno' | 'legado'
  /** Idioma da interface; sem valor, segue o do Windows. */
  lang?: 'pt' | 'en'
  split: number; showThinking: boolean; closeToTray: boolean
  /** Última escolha de modelo/esforço/permissões por agente: conversas novas começam com ela. */
  lastCfg: Record<string, Pick<PaneCfg, 'model' | 'effort' | 'mode'>>
  sidebarWidth: number; activityOpen: boolean; activityWidth: number; autoStart: boolean; rightTab: 'activity' | 'preview'
  /** Prévia em tela cheia, com a caixa de mensagem flutuando onde o usuário deixou. */
  previewFull: boolean; floatPos?: { x: number; y: number }
  userName: string; userAvatar: string
}
export interface AppState {
  version: 1
  settings: Settings
  connections: Connection[]
  agents: AgentDef[]
  profiles: Profile[]
  conversations: Conversation[]
  usage: Record<string, UsageSnapshot>
  learnedModels: Record<string, Option[]>
  acpCaps: Record<string, { models?: Option[]; modes?: Option[] }>
  modelEfforts: Record<string, ModelEfforts>
  /** Comandos com / e skills que cada CLI anuncia. */
  cliCommands: Record<string, CliCommand[]>
  activeId?: string
}

/**
 * Esforços por modelo. POST-013: o lido no diagnóstico guarda a origem (source) e a versão da CLI; sem source, é a
 * tabela do app. Na conexão local fica na chave do agente (é o que a tela de modelos lê); por SSH, em `conexão:agente`.
 */
export type ModelEfforts = NonNullable<Detection['efforts']> & { source?: 'detect'; version?: string }

// Modelos conhecidos (aparecem na hora). O diagnóstico do CLI atualiza a lista quando surgir modelo novo.
const LMHX = ['low', 'medium', 'high', 'xhigh'], LMH = ['low', 'medium', 'high'], UP_TO_ULTRA = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const KNOWN_MODELS: Record<string, { models: Option[]; efforts: ModelEfforts }> = {
  agy: {
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon' }, { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' }, { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }],
    efforts: { slug: true, map: { 'gemini-4-neon': LMHX, 'gemini-4-carbon': LMH, 'gemini-4-hydrogen': LMHX, 'claude-opus-5-5': LMH, 'claude-sonnet-5-5': LMH } }
  },
  codex: {
    models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'].map((id) => ({ id, label: modelLabel(id) })),
    efforts: { slug: false, map: { 'gpt-6.2-sol': UP_TO_ULTRA, 'gpt-6.2-astra': UP_TO_ULTRA, 'gpt-6.1-terra': UP_TO_ULTRA, 'gpt-6.1-sol': UP_TO_ULTRA,
      'gpt-6-astra': UP_TO_ULTRA, 'gpt-6-sol': UP_TO_ULTRA, 'gpt-6-luna': UP_TO_ULTRA.slice(0, 5), 'gpt-5.6-luna': UP_TO_ULTRA.slice(0, 5) } }
  }
}

/** Arquivos colados (Ctrl+V) ou arrastados → caminhos para anexar; prints sem arquivo são salvos antes. */
export async function filesFrom(list: FileList | null | undefined): Promise<string[]> {
  const out: string[] = []
  for (const f of [...(list ?? [])]) {
    const p = api.filePath(f) || await api.saveClip(f.name || (f.type === 'image/png' ? 'print.png' : 'arquivo'), await f.arrayBuffer())
    if (p) out.push(p)
  }
  return out
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

export const LOCAL: Connection = { id: 'local', name: 'Este computador', kind: 'local' }
export const DEFAULT_AGENTS: AgentDef[] = [
  { id: 'claude', name: 'Claude CLI', kind: 'claude', command: 'claude', args: [], builtin: true },
  { id: 'gemini', name: 'Gemini CLI', kind: 'gemini', command: 'gemini', args: [], builtin: true },
  { id: 'agy', name: 'Antigravity', kind: 'acp', command: 'agy', args: ['acp'], builtin: true },
  { id: 'codex', name: 'Codex', kind: 'codex', command: 'codex', args: [], builtin: true }
]

/** Estado inicial; também o que preenche campos ausentes de um histórico antigo ao abrir. */
export const defaults = (): AppState => ({
  version: 1,
  settings: { theme: 'system', fontSize: 14, sidebarOpen: true, split: 0.5, showThinking: false, closeToTray: true, lastCfg: {}, sidebarWidth: 248, activityOpen: true, activityWidth: 232, autoStart: false, rightTab: 'activity', previewFull: false, userName: '', userAvatar: '' },
  connections: [LOCAL],
  agents: DEFAULT_AGENTS,
  profiles: [],
  conversations: [],
  usage: {},
  learnedModels: Object.fromEntries(Object.entries(KNOWN_MODELS).map(([k, v]) => [k, v.models])),
  acpCaps: {},
  modelEfforts: Object.fromEntries(Object.entries(KNOWN_MODELS).map(([k, v]) => [k, v.efforts])),
  cliCommands: {}
})

/** POST-013: onde fica o catálogo de esforços de um agente numa conexão (veja ModelEfforts). */
export const catalogKey = (s: Pick<AppState, 'connections'>, connectionId: string, agentId: string) =>
  s.connections.find((c) => c.id === connectionId)?.kind === 'ssh' ? usageKey(connectionId, agentId) : agentId

/**
 * Resultado de um diagnóstico no estado (o App chama ao terminar cada um). POST-013: o catálogo fica com a conexão e a
 * versão em que foi lido; um diagnóstico novo sem catálogo apaga o que veio de um diagnóstico anterior nessa conexão
 * (na local, volta a tabela do app). Comandos e a lista de modelos seguem como antes.
 */
export function withDetection(st: AppState, connectionId: string, agentId: string, r: Detection): AppState {
  let next = st
  if (r.commands?.length) next = { ...next, cliCommands: { ...next.cliCommands, [agentId]: r.commands } }
  if (r.models?.length) next = { ...next, learnedModels: { ...next.learnedModels, [agentId]: r.models } }
  const key = catalogKey(next, connectionId, agentId)
  if (r.efforts) return { ...next, modelEfforts: { ...next.modelEfforts, [key]: { ...r.efforts, source: 'detect', ...(r.version ? { version: r.version } : {}) } } }
  if (r.found && next.modelEfforts[key]?.source === 'detect') {
    const me = { ...next.modelEfforts }
    const known = key === agentId ? KNOWN_MODELS[agentId]?.efforts : undefined
    if (known) me[key] = known
    else delete me[key]
    next = { ...next, modelEfforts: me }
  }
  return next
}

/**
 * Troca de agente ou de pasta num lado (App.restartSide): sessão nova, apresentação de novo e o repasse com um id
 * próprio (POST-018). Devolve o id para o resumo pedido agora só valer para esta troca.
 */
export function restartPane(s: AppState, convId: string, idx: 0 | 1, patch: Partial<Pane>, handoff?: Omit<NonNullable<Pane['handoff']>, 'id' | 'summary'>, id = uid()) {
  const h = handoff ? { ...handoff, id } : undefined
  return { state: mapPane(s, convId, idx, (p) => ({ ...p, ...patch, sessionId: undefined, sessionKey: undefined, handoff: h, ctx: undefined, introduced: false })), handoffId: h?.id }
}
/** Resumo de uma troca (POST-018): gravado só se o repasse do lado ainda é o daquela troca; atrasado, é descartado. */
export const withSideSummary = (s: AppState, convId: string, idx: 0 | 1, handoffId: string, summary: string) =>
  mapPane(s, convId, idx, (p) => (p.handoff?.id === handoffId ? { ...p, handoff: { ...p.handoff, summary } } : p))

export const paneCfg = (agentId: string, s?: AppState): PaneCfg => ({ agentId, model: '', effort: '', mode: '', ...s?.settings.lastCfg?.[agentId] })

export function newConversation(o: { connectionId: string; path: string; a: PaneCfg; b: PaneCfg; profile?: Profile }): Conversation {
  const now = Date.now()
  const id = uid()
  return {
    id, title: 'Nova conversa', connectionId: o.connectionId, path: o.path || `~/Volitt/conversas/${id}`, scratch: !o.path || undefined, profileId: o.profile?.id,
    createdAt: now, updatedAt: now,
    panes: [{ ...o.a, messages: [] }, { ...o.b, messages: [] }],
    coordinator: o.profile?.coordinator ?? 1, target: 0
  }
}

/** Estado global com persistência atômica (debounce) no processo principal. */
export function useAppState() {
  const [state, setState] = useState<AppState | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  const routesSent = useRef('')

  useEffect(() => {
    Promise.all([api.loadStore(), hostView()]).then(([saved, host]: [AppState | null, HostView]) => {
      const d = defaults()
      if (!saved) return setState(d)
      // Agentes embutidos novos aparecem mesmo para quem já tinha dados salvos.
      // O nome antigo "Claude Code" (o harness) vira "Claude CLI".
      const agents = [...saved.agents.map((a) => (a.builtin && a.id === 'claude' && a.name === 'Claude Code' ? { ...a, name: 'Claude CLI' } : a)), ...d.agents.filter((a) => !saved.agents.some((s) => s.id === a.id))]
      const connections = saved.connections.some((c) => c.id === 'local') ? saved.connections : [LOCAL, ...saved.connections]
      // Execuções interrompidas pelo fechamento do app não ficam "em andamento" para sempre. As que seguem no processo
      // principal (a tela só recarregou, E5 · T23) continuam abertas: o motor as retoma, com a cópia mais nova da tarefa.
      const conversations = mergeHosted(saved.conversations, host.tasks).map((c) => reconcileTasks({ ...c, panes: c.panes.map((p) => ({ ...p, messages: p.messages.map((m) =>
        m.status === 'streaming' && !host.live.has(m.id) ? { ...m, status: 'stopped' as const, parts: m.parts.map((x) => (x.k === 'perm' && x.state === 'pending' ? { ...x, state: 'denied' as const } : x)) } : m) })) as [Pane, Pane] }, Date.now(), host.known))
      setState({ ...d, ...saved, settings: { ...d.settings, ...saved.settings }, agents, connections, conversations,
        learnedModels: { ...d.learnedModels, ...saved.learnedModels }, modelEfforts: { ...d.modelEfforts, ...saved.modelEfforts }, cliCommands: saved.cliCommands ?? {} })
    })
  }, [])

  // POST-020: o main resolve agente, conexão e pasta por este cadastro. Vai na hora (efeito de layout, antes de qualquer
  // pedido feito a partir do estado novo), e só quando muda; a gravação no disco continua com o intervalo de 0,7 s.
  useLayoutEffect(() => {
    if (!state) return
    const routes = routesOf(state), sig = routesSig(routes)
    if (sig === routesSent.current) return
    routesSent.current = sig
    void api.syncRoutes(routes)
  }, [state])

  useEffect(() => {
    if (!state) return
    clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => api.saveStore(state), 700)
    const flush = () => { clearTimeout(saveTimer.current); api.saveStoreSync(state) }
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [state])

  const update = useCallback((fn: (s: AppState) => AppState) => setState((s) => (s ? fn(s) : s)), [])
  return [state, update] as const
}

// ---------- Atualizações imutáveis ----------

export const mapConv = (s: AppState, id: string, fn: (c: Conversation) => Conversation): AppState =>
  ({ ...s, conversations: s.conversations.map((c) => (c.id === id ? fn(c) : c)) })

export const mapPane = (s: AppState, convId: string, idx: 0 | 1, fn: (p: Pane) => Pane): AppState =>
  mapConv(s, convId, (c) => {
    const panes = [...c.panes] as [Pane, Pane]
    panes[idx] = fn(panes[idx])
    return { ...c, panes, updatedAt: Date.now() }
  })

export const mapMsg = (p: Pane, msgId: string, fn: (m: Msg) => Msg): Pane =>
  ({ ...p, messages: p.messages.map((m) => (m.id === msgId ? fn(m) : m)) })

/**
 * Tarefa da Equipe que estava rodando quando o app fechou: o estado real é incerto (a escritora pode ter mexido
 * na pasta). Vira "interrompida", com cartão, e pede reconciliação; nunca ganha prova nem confirmação.
 * `live`: tarefas que o processo principal ainda conhece (a tela só recarregou, E5 · T23). Ficam como estão: o motor
 * as fecha como pendentes (controller_lost), depois da chamada que ainda estiver rodando.
 */
export function reconcileTasks(c: Conversation, now = Date.now(), live?: ReadonlySet<string>): Conversation {
  const open = (t: TeamTask) => t.state === 'running' && !live?.has(t.id)
  if (!c.tasks?.some(open)) return c
  const cut = c.tasks.filter(open)
  const tasks = c.tasks.map((t) => (open(t) ? { ...t, state: 'interrupted' as const, updatedAt: now } : t))
  const panes = [...c.panes] as [Pane, Pane]
  panes[c.coordinator] = { ...panes[c.coordinator], messages: [...panes[c.coordinator].messages,
    ...cut.map((t) => ({ id: uid(), from: 'app' as const, ts: now, parts: [{ k: 'task' as const, taskId: t.id }], status: 'done' as const }))] }
  return { ...c, tasks, panes }
}

/** O que o processo principal ainda guarda depois de a tela recarregar (E5 · T23). */
export interface HostView { live: Set<string>; known: Set<string>; tasks: { convId: string; task: TeamTask }[] }

/** Execuções e tarefas no main. Sem resposta (ou VOLITT_TASK_HOST=0): nada, e vale o comportamento anterior. */
export async function hostView(): Promise<HostView> {
  const [runs, tasks] = await Promise.all([
    Promise.resolve(api.agentActive()).catch(() => []), Promise.resolve(api.taskSnapshot()).catch(() => [])])
  const rs = Array.isArray(runs) ? runs : [], ts = Array.isArray(tasks) ? tasks : []
  return { live: new Set(rs.map((r) => r.msgId).filter((x): x is string => !!x)), known: new Set(ts.map((x) => x.task?.id).filter(Boolean)), tasks: ts }
}

/**
 * Junta as cópias de tarefa do main ao histórico salvo (E5 · T23): vale a de maior sequência, na mesma conversa.
 * Uma tarefa que a tela não chegou a gravar entra no fim da lista da conversa.
 */
export function mergeHosted(convs: Conversation[], hosted: { convId: string; task: TeamTask }[]): Conversation[] {
  if (!hosted.length) return convs
  return convs.map((c) => {
    const mine = hosted.filter((h) => h.convId === c.id && h.task && typeof h.task.id === 'string')
    if (!mine.length) return c
    let tasks = c.tasks ?? []
    for (const { task } of mine) {
      const i = tasks.findIndex((x) => x.id === task.id)
      if (i < 0) tasks = [...tasks, task]
      else if ((task.seq ?? 0) > (tasks[i].seq ?? 0)) tasks = tasks.map((x, j) => (j === i ? task : x))
    }
    return tasks === c.tasks ? c : { ...c, tasks }
  })
}

export const usageKey = (connectionId: string, agentId: string) => `${connectionId}:${agentId}`
export const detectKey = usageKey

export type Detections = Record<string, Detection | 'loading'>
