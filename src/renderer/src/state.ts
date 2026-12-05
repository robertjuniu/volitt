import { useCallback, useEffect, useRef, useState } from 'react'
import { modelLabel } from '../../main/adapters'
import type { AgentDef, CliCommand, Connection, Detection, Option, UsageSnapshot } from '../../shared/types'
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
  | { k: 'check'; title: string; ok: boolean; output: string; durationMs: number }
  | { k: 'summary'; decision: string; items: { label: string; values: string[] }[] }

export interface Msg {
  id: string
  from: 'user' | 'agent' | 'app' | 'peer'
  peer?: string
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
}
export interface Pane extends PaneCfg {
  sessionId?: string; sessionKey?: string; messages: Msg[]
  /** Até quando este lado já recebeu o que foi dito do outro lado e a memória do projeto. */
  peerSeenAt?: number; memSeenAt?: number
  /** Troca de agente: o que o anterior fez neste lado, entregue na próxima mensagem ao novo. */
  handoff?: { from: string; summary?: string; recent: string; intro?: string }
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
}
export interface SavedTask { id: string; name: string; goal: string }
export interface Profile {
  id: string; name: string; connectionId: string; path: string
  instructions: string; criteria: string; testCommand: string; testTimeoutSec: number; maxRounds: number
  team: [PaneCfg, PaneCfg]; coordinator: 0 | 1; tasks: SavedTask[]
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

export type ModelEfforts = NonNullable<Detection['efforts']>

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

const defaults = (): AppState => ({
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

  useEffect(() => {
    api.loadStore().then((saved: AppState | null) => {
      const d = defaults()
      if (!saved) return setState(d)
      // Agentes embutidos novos aparecem mesmo para quem já tinha dados salvos.
      // O nome antigo "Claude Code" (o harness) vira "Claude CLI".
      const agents = [...saved.agents.map((a) => (a.builtin && a.id === 'claude' && a.name === 'Claude Code' ? { ...a, name: 'Claude CLI' } : a)), ...d.agents.filter((a) => !saved.agents.some((s) => s.id === a.id))]
      const connections = saved.connections.some((c) => c.id === 'local') ? saved.connections : [LOCAL, ...saved.connections]
      // Execuções interrompidas pelo fechamento do app não ficam "em andamento" para sempre.
      const conversations = saved.conversations.map((c) => ({ ...c, panes: c.panes.map((p) => ({ ...p, messages: p.messages.map((m) =>
        m.status === 'streaming' ? { ...m, status: 'stopped' as const, parts: m.parts.map((x) => (x.k === 'perm' && x.state === 'pending' ? { ...x, state: 'denied' as const } : x)) } : m) })) as [Pane, Pane] }))
      setState({ ...d, ...saved, settings: { ...d.settings, ...saved.settings }, agents, connections, conversations,
        learnedModels: { ...d.learnedModels, ...saved.learnedModels }, modelEfforts: { ...d.modelEfforts, ...saved.modelEfforts }, cliCommands: saved.cliCommands ?? {} })
    })
  }, [])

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

export const usageKey = (connectionId: string, agentId: string) => `${connectionId}:${agentId}`
export const detectKey = usageKey

export type Detections = Record<string, Detection | 'loading'>
