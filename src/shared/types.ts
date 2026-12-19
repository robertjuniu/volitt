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
  | { t: 'error'; message: string; kind?: 'auth' | 'quota' | 'missing' | 'deadline' | 'trust' | 'other' }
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
  /** Tempo que ainda resta à tarefa (ms, E4 · T19): no fim, o executor cancela e encerra a execução. */
  deadlineMs?: number
  /** Mensagem da resposta na conversa (E5 · T23): a tela recarregada acha onde continuar mostrando a execução. */
  msgId?: string
  /** Tarefa da Equipe que fez a chamada, com papel e revisão (E5 · T23). */
  task?: { id: string; role: 'plan' | 'writer' | 'review'; revision: number }
}

export interface RunResult {
  ok: boolean
  stopped?: boolean
  sessionId?: string
  text: string
  error?: string
  /** Encerrada pelo prazo da tarefa (não pelo Parar). */
  endedBy?: 'deadline'
  /** SSH: o fim remoto não foi confirmado (a conexão caiu ou foi fechada sem o código de saída). Não reenviar sozinho. */
  uncertain?: boolean
  /** Tempo (ms) em que a execução esperou a pessoa responder a pedidos de permissão: fora do prazo da tarefa. */
  waitMs?: number
  /**
   * Número do último evento enviado à tela (E5 · T23). A resposta do pedido pode chegar antes dos últimos eventos: a
   * ponte espera até ver este número antes de devolver, para a mensagem não terminar sem o fim do texto.
   */
  lastSeq?: number
}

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

export interface CmdResult {
  code: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number
  /** Saída acima do teto de leitura: stdout/stderr trazem o fim, começando com "…"; aqui, o total lido de cada um. */
  cut?: { stdout: number; stderr: number }
}

// ---------- Importação de outros apps ----------
export type ImportSource = 'claude' | 'codex' | 'agy-app'
/** origin: arquivo ou banco lido (só leitura), mostrado antes de importar. */
export interface ImportConv { source: ImportSource; id: string; title: string; cwd: string; updatedAt: number; project?: string; origin?: string }
export interface ImportProject { source: ImportSource; id: string; name: string; path: string }
export interface ImportScan { projects: ImportProject[]; conversations: ImportConv[] }
export interface ImportMsg { from: 'user' | 'agent'; text: string; ts: number }
/**
 * Resultado de ler uma conversa de outro app (E7 · T30). ok: formato reconhecido; parcial: reconhecido, com linhas
 * ilegíveis que ficaram de fora (skipped); desconhecido: nada reconhecível (nada é importado); ausente: a origem sumiu.
 */
export interface ImportResult { msgs: ImportMsg[]; format: 'ok' | 'parcial' | 'desconhecido' | 'ausente'; skipped: number; origin: string | null }
