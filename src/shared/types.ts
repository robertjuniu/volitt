// Tipos compartilhados entre o processo principal e a interface.

export type AdapterKind = 'claude' | 'codex' | 'gemini' | 'acp' | 'plain'

export interface Connection {
  id: string
  name: string
  kind: 'local' | 'ssh'
  host?: string
  port?: number
  user?: string
  auth?: 'key' | 'password' | 'agent'
  keyPath?: string
  /** Senha cifrada pelo cofre do Windows (safeStorage), em base64. */
  passwordEnc?: string
  /** Impressão digital SHA256 da chave do host, gravada na primeira conexão (TOFU). */
  hostFingerprint?: string
}

/** Um CLI de IA que o app sabe chamar. */
export interface AgentDef {
  id: string
  name: string
  kind: AdapterKind
  /** Executável (nome no PATH ou caminho completo). */
  command: string
  /** Argumentos fixos extras (ex.: ["acp"] para `agy acp`). */
  args: string[]
  builtin?: boolean
}

export interface Option { id: string; label: string; hint?: string }

export interface Capabilities {
  models: Option[]
  efforts: Option[]
  modes: Option[]
  effortUnavailable?: string
  modelNote?: string
  resume: boolean
  quota: boolean
  permissions: boolean
}

export interface UsageWindow {
  id: string
  label: string
  /** 0..1 */
  utilization: number | null
  resetsAt?: number // epoch ms
  status?: string
}

export interface RunUsage {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  costUSD?: number
  durationMs?: number
  /** Tokens que a conversa ocupa agora na janela de contexto, e o tamanho da janela. */
  context?: number
  contextWindow?: number
}

export interface UsageSnapshot {
  plan?: 'subscription' | 'api' | 'unknown'
  planLabel?: string
  windows?: UsageWindow[]
  lastRun?: RunUsage
  updatedAt: number
}

export type AgentEvent =
  | { t: 'session'; sessionId: string; model?: string; plan?: UsageSnapshot['plan'] }
  | { t: 'caps'; models?: Option[]; modes?: Option[]; currentModel?: string; currentMode?: string; commands?: CliCommand[] }
  | { t: 'text'; delta: string }
  | { t: 'thinking'; delta: string }
  | { t: 'tool'; id: string; title: string; detail?: string; status: 'running' | 'done' | 'error'; output?: string; images?: string[] }
  | { t: 'permission'; requestId: string; title: string; detail?: string }
  | { t: 'usage'; run?: RunUsage; windows?: UsageWindow[] }
  | { t: 'error'; message: string; kind?: 'auth' | 'quota' | 'missing' | 'other' }
  | { t: 'log'; text: string }
  | { t: 'done'; ok: boolean; stopped?: boolean }

export interface RunRequest {
  runId: string
  /** Chave estável do painel (conversa + lado), usada para manter processos ACP vivos. */
  paneKey: string
  connection: Connection
  agent: AgentDef
  cwd: string
  prompt: string
  model?: string
  effort?: string
  mode?: string
  sessionId?: string
  attachments?: string[]
  /** Conversa sem pasta: cria a pasta própria dela antes de rodar. */
  ensureDir?: boolean
}

export interface RunResult { ok: boolean; stopped?: boolean; sessionId?: string; text: string; error?: string }

export interface Detection {
  agentId: string
  found: boolean
  path?: string
  version?: string
  login?: { ok: boolean | null; label: string }
  error?: string
  hint?: string
  models?: Option[]
  /** Esforços por modelo; slug = o esforço faz parte do ID do modelo (Antigravity). */
  efforts?: { slug: boolean; map: Record<string, string[]> }
  /** Comandos com / e skills que a CLI oferece. */
  commands?: CliCommand[]
}

export interface CliCommand { name: string; description?: string; hint?: string }

export interface CmdResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number }

// ---------- Importação de outros apps ----------
export type ImportSource = 'claude' | 'codex' | 'agy-app'
export interface ImportConv { source: ImportSource; id: string; title: string; cwd: string; updatedAt: number; project?: string }
export interface ImportProject { source: ImportSource; id: string; name: string; path: string }
export interface ImportScan { projects: ImportProject[]; conversations: ImportConv[] }
export interface ImportMsg { from: 'user' | 'agent'; text: string; ts: number }
