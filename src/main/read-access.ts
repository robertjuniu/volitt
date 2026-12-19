// Leitura efetiva da coordenadora (POST-003). O nome do modo (dontAsk, default, read-only) não prova que a execução só
// lê: regras pré-autorizadas, ganchos e argumentos do próprio CLI podem liberar escrita. O processo principal decide
// pela combinação em uso: CLI e argumentos, configuração efetiva lida na pasta, sistema, conexão e uma prova
// registrada para essa configuração. Sem prova, planejamento e revisão autônomos não começam; a pessoa confere.
//
// Uma prova é um smoke consentido na combinação exata (tentar escrever em pasta descartável no modo de leitura e
// conferir que nada mudou). Esta versão não coleta provas: sem o registro, nenhuma combinação real é elegível e a
// Equipe fica no modo manual. O teste com fixture valida a decisão do app, não o CLI do fornecedor.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterKind, AgentDef, Connection } from '../shared/types'
import { reviewAccess, type ReviewAccess } from '../shared/review-access'

/** Configuração efetiva do CLI, lida pelo main: digest do que vale e o que libera escrita ou comando. */
export interface EffectiveConfig { digest: string; permissive: string[] }

/** Prova de leitura efetiva de uma combinação (CLI, conexão, sistema e digest da configuração). */
export interface ReadProof { kind: AdapterKind; transport: 'local' | 'ssh'; platform: string; config: string; method: string; at: number }

export interface ReadDeps {
  platform: string
  /** Configuração efetiva do CLI para a pasta; null = não deu para ler (conta como não comprovada). */
  config: (agent: AgentDef, cwd: string) => EffectiveConfig | null
  /** Provas registradas no main. */
  proofs: () => ReadProof[]
}

/** Argumentos do agente que mudam permissões, sandbox ou configuração: com eles o modo pedido deixa de valer sozinho. */
const PERMISSIVE_ARGS: Partial<Record<AdapterKind, RegExp>> = {
  claude: /^--(dangerously-skip-permissions|permission-mode|allowed-?tools|settings|add-dir|mcp-config)(=|$)/i,
  gemini: /^(-y|--yolo|--approval-mode(=|$)|--allowed-tools(=|$)|--allowed-mcp-server-names(=|$))/i,
  codex: /^(-c|-s|-p|--config(=|$)|--sandbox(=|$)|--profile(=|$)|--full-auto|--dangerously-bypass-approvals-and-sandbox)/i
}

/**
 * A coordenadora pode planejar e revisar sozinha? A matriz (CLI com modo de leitura, local, Windows) é condição
 * necessária; depois, argumentos e configuração sem liberação de escrita e uma prova para essa configuração.
 */
export function effectiveReadAccess(i: { agent: AgentDef; connection: Pick<Connection, 'kind'>; cwd: string }, d: ReadDeps): ReviewAccess {
  const base = reviewAccess({ kind: i.agent.kind, connection: i.connection.kind, platform: d.platform })
  if (!base.ok) return base
  const flag = PERMISSIVE_ARGS[i.agent.kind]
  if (flag && (i.agent.args ?? []).some((a) => flag.test(String(a)))) return { ok: false, reason: 'config_permissive' }
  const cfg = d.config(i.agent, i.cwd)
  if (!cfg) return { ok: false, reason: 'read_unproven' }
  if (cfg.permissive.length) return { ok: false, reason: 'config_permissive' }
  const proven = d.proofs().some((p) => p.kind === i.agent.kind && p.transport === i.connection.kind && p.platform === d.platform && p.config === cfg.digest)
  return proven ? base : { ok: false, reason: 'read_unproven' }
}

/**
 * Planejamento e revisão da Equipe (papéis plan e review) só começam com leitura efetiva e no modo dela. Devolve o
 * motivo da recusa, ou null quando pode rodar. Outros papéis e conversas comuns não passam por aqui.
 */
export function readOnlyRefusal(req: { task?: { role: string }; mode?: string }, access: ReviewAccess): string | null {
  const role = req.task?.role
  if (role !== 'plan' && role !== 'review') return null
  if (!access.ok) return access.reason
  return (req.mode ?? '') === access.mode ? null : 'mode_mismatch'
}

// ---------- Configuração efetiva lida dos arquivos (só local) ----------

const WRITE_TOOL = /^(edit|write|multiedit|notebookedit|bash|powershell|mcp__)/i
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const nonEmpty = (x: unknown) => (Array.isArray(x) ? x.length > 0 : isObj(x) ? Object.keys(x).length > 0 : !!x)

/** Arquivos de configuração que valem para o CLI nesta pasta (usuário, projeto, local e gerenciado). */
export function configFiles(kind: AdapterKind, cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.USERPROFILE || env.HOME || ''
  if (kind === 'claude') {
    const user = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    return [join(env.ProgramFiles || 'C:\\Program Files', 'ClaudeCode', 'managed-settings.json'), join(user, 'settings.json'),
      join(cwd, '.claude', 'settings.json'), join(cwd, '.claude', 'settings.local.json')]
  }
  if (kind === 'gemini') return [join(home, '.gemini', 'settings.json'), join(cwd, '.gemini', 'settings.json')]
  if (kind === 'codex') return [join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')]
  return []
}

/** O que, numa configuração lida, libera escrita ou comando sem perguntar (regras allow, ganchos, aceite automático). */
export function permissiveIn(kind: AdapterKind, json: unknown): string[] {
  if (!isObj(json)) return []
  const out: string[] = []
  if (nonEmpty(json.hooks)) out.push('hooks')
  if (kind === 'claude') {
    const allow = isObj(json.permissions) && Array.isArray(json.permissions.allow) ? json.permissions.allow : []
    for (const r of allow) if (typeof r === 'string' && WRITE_TOOL.test(r.trim())) out.push(`allow ${r}`)
  }
  if (kind === 'gemini') {
    const tools = isObj(json.tools) ? json.tools : {}
    if (json.autoAccept === true || tools.autoAccept === true) out.push('autoAccept')
    if (nonEmpty(tools.allowed) || nonEmpty(json.allowedTools)) out.push('tools.allowed')
  }
  return out
}

/**
 * Lê a configuração efetiva: o digest cobre todos os arquivos (ausente também conta) e os argumentos; JSON ilegível
 * devolve null (configuração desconhecida). TOML do Codex entra só no digest: o sandbox vem do argumento da execução.
 */
export function readCliConfig(agent: AgentDef, cwd: string, env: NodeJS.ProcessEnv = process.env, read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null)): EffectiveConfig | null {
  const h = createHash('sha256').update(`${agent.kind}\n${JSON.stringify(agent.args ?? [])}\n`)
  const permissive: string[] = []
  for (const f of configFiles(agent.kind, cwd, env)) {
    let text: string | null
    try { text = read(f) } catch { return null }
    h.update(`${f}\n${text ?? '<ausente>'}\n`)
    if (text === null || !f.endsWith('.json')) continue
    let json: unknown
    try { json = JSON.parse(text) } catch { return null }
    permissive.push(...permissiveIn(agent.kind, json).map((p) => `${f}: ${p}`))
  }
  return { digest: h.digest('hex'), permissive }
}

/** Provas gravadas pelo main (arquivo próprio). Ausente ou ilegível: nenhuma prova. */
export function loadProofs(file: string): ReadProof[] {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(list) ? list.filter((p): p is ReadProof => isObj(p) && typeof p.kind === 'string' && (p.transport === 'local' || p.transport === 'ssh')
      && typeof p.platform === 'string' && typeof p.config === 'string' && /^[0-9a-f]{64}$/.test(p.config) && typeof p.method === 'string' && typeof p.at === 'number') : []
  } catch { return [] }
}
