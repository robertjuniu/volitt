// Manifesto local por tentativa (E4 · T17). Cada chamada de modelo da Equipe deixa um registro na tarefa (fica com a
// conversa e some quando ela é apagada). A exportação é escolha da pessoa e leva só metadados: IDs opacos, versões,
// limites, papéis, hash do prompt, tamanhos, tempos, uso com unidade e origem, estado e causa. Nunca o texto do
// objetivo, dos prompts ou das respostas, credenciais, comando do teste, caminhos ou nomes. Medida ausente é null
// (desconhecido), nunca zero inventado. Puro: o motor, o processo principal e os testes usam as mesmas regras.
import type { CheckStatus, Decision, TaskReason, TaskState, TeamTask } from './acceptance'

export type CallRole = 'plan' | 'writer' | 'review'
/**
 * ok; error (a CLI falhou); stopped (Parar); deadline (prazo da tarefa); uncertain (fim não confirmado: SSH caiu ou a ponte
 * com o processo do app falhou); started (POST-008: despachada e sem fim registrado; o fim, quando chega, substitui o recibo).
 */
export type CallStatus = 'ok' | 'error' | 'stopped' | 'deadline' | 'uncertain' | 'started'

export interface CallUsage {
  /** Entrada total da chamada, contando o que veio do cache: a mesma conta para todas as CLIs (ver usageOf). */
  input: number | null
  output: number | null
  /** Parte da entrada lida do cache e parte gravada nele; null quando a CLI não informa. */
  cacheRead: number | null
  cacheWrite: number | null
  costUSD: number | null
  unit: 'tokens'
  /** De onde veio: o que a CLI informou no fim da execução. */
  origin: 'cli'
}

/**
 * Uso que a CLI informou no fim da execução → registro do manifesto, com `input` sempre como entrada total. O Claude
 * informa a entrada sem o cache (lido e gravado vêm à parte), então os três são somados; Codex e Gemini já informam a
 * entrada total, com a parte do cache dentro. Sem a entrada informada, ela fica null (o cache sozinho não vira entrada).
 */
export function usageOf(kind: string, u?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; costUSD?: number } | null): CallUsage | null {
  if (!u) return null
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null)
  const input = n(u.input), cacheRead = n(u.cacheRead), cacheWrite = n(u.cacheWrite)
  return {
    input: input === null ? null : kind === 'claude' ? input + (cacheRead ?? 0) + (cacheWrite ?? 0) : input,
    output: n(u.output), cacheRead, cacheWrite, costUSD: n(u.costUSD), unit: 'tokens', origin: 'cli'
  }
}

export interface CallRecord {
  /** Ordem na tarefa (1, 2, …): é a contagem que o orçamento usa. */
  n: number
  role: CallRole
  /** Rodada da escritora (0 = plano). */
  round: number
  /** Nova tentativa com o modelo liberado na conta (conta no orçamento). */
  retry?: boolean
  agentKind: string
  transport: 'local' | 'ssh'
  /** Pedido = o que o app mandou (null: padrão da CLI); observado = o que a CLI informou (null: não informou). */
  model: { requested: string | null; observed: string | null }
  effort: { requested: string | null; observed: string | null }
  /** Modo de acesso visto na sessão (assinatura ou API), sem segredo; null: a CLI não informou. */
  auth: 'subscription' | 'api' | 'unknown' | null
  /** SHA-256 do prompt enviado (null: não deu para calcular). */
  promptHash: string | null
  promptBytes: number
  outputBytes: number
  /** Relógio de parede no início (ms) e duração pelo relógio monotônico. */
  startedAt: number
  durationMs: number
  /** Parte da duração em que a chamada esperou a pessoa responder a pedidos de permissão (fora do prazo da tarefa). */
  waitMs?: number
  usage: CallUsage | null
  status: CallStatus
  /** Classe da falha (auth, quota, missing, other, model_unavailable…); nunca o texto do erro. */
  cause: string | null
}

export interface ManifestRound {
  revision: number
  change: 'yes' | 'no' | 'unknown' | null
  check: CheckStatus | null
  checkReason: string | null
  review: Decision | null
}

export interface TaskManifest {
  format: 'volitt.task-manifest'
  v: 1
  exportedAt: number
  app: { version: string | null }
  task: {
    id: string
    attempt: number
    revision: number
    state: TaskState
    reason: TaskReason | null
    createdAt: number
    updatedAt: number
    /** grants: ampliações explícitas pedidas pela pessoa (POST-004); ausente em manifesto anterior. */
    limits: { maxRounds: number; testTimeoutSec: number; totalMinutes: number | null; maxCalls: number | null; testConfigured: boolean; grants?: number }
    rounds: ManifestRound[]
    /** Chamadas auxiliares (título, resumo) durante a tarefa; null em tarefa antiga, sem registro. */
    helpers: number | null
  }
  calls: CallRecord[]
  /**
   * Somas só do que é conhecido. usageKnown e costKnown dizem de quantas chamadas veio cada soma: custo conhecido em
   * 2 de 3 chamadas é um total parcial, não o custo da tarefa.
   */
  totals: {
    calls: number | null; retries: number | null; helpers: number | null; failed: number | null; usageKnown: number | null
    input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; costUSD: number | null; costKnown: number | null
  }
}

const ROLES: CallRole[] = ['plan', 'writer', 'review']
const STATUSES: CallStatus[] = ['ok', 'error', 'stopped', 'deadline', 'uncertain', 'started']
const STATES: TaskState[] = ['running', 'verified', 'test_passed', 'delivered', 'answered', 'vetoed', 'pending', 'confirmed', 'cancelled', 'interrupted', 'superseded']
const CHECKS: CheckStatus[] = ['not_configured', 'passed', 'failed', 'timed_out', 'cancelled', 'unknown', 'not_run']
const DECISIONS: Decision[] = ['accept', 'revise', 'blocked']

/** Soma do que é conhecido; nenhum valor conhecido = null. */
const sumKnown = (xs: (number | null | undefined)[]) => {
  const known = xs.filter((x): x is number => typeof x === 'number')
  return known.length ? known.reduce((a, b) => a + b, 0) : null
}

/** Só os campos do registro, na forma da exportação (sem nada a mais que tenha entrado no objeto). */
function cleanCall(c: CallRecord): CallRecord {
  return {
    n: c.n, role: c.role, round: c.round, retry: !!c.retry, agentKind: c.agentKind, transport: c.transport,
    model: { requested: c.model.requested ?? null, observed: c.model.observed ?? null },
    effort: { requested: c.effort.requested ?? null, observed: c.effort.observed ?? null },
    auth: c.auth ?? null, promptHash: c.promptHash ?? null, promptBytes: c.promptBytes, outputBytes: c.outputBytes,
    startedAt: c.startedAt, durationMs: c.durationMs, ...(typeof c.waitMs === 'number' && c.waitMs > 0 ? { waitMs: c.waitMs } : {}),
    usage: c.usage ? {
      input: c.usage.input ?? null, output: c.usage.output ?? null, cacheRead: c.usage.cacheRead ?? null, cacheWrite: c.usage.cacheWrite ?? null,
      costUSD: c.usage.costUSD ?? null, unit: 'tokens', origin: 'cli'
    } : null,
    status: c.status, cause: c.cause ?? null
  }
}

function totalsOf(calls: CallRecord[] | null, helpers: number | null): TaskManifest['totals'] {
  if (!calls) return { calls: null, retries: null, helpers, failed: null, usageKnown: null, input: null, output: null, cacheRead: null, cacheWrite: null, costUSD: null, costKnown: null }
  return {
    calls: calls.length, retries: calls.filter((c) => c.retry).length, helpers, failed: calls.filter((c) => c.status !== 'ok').length,
    usageKnown: calls.filter((c) => c.usage).length,
    input: sumKnown(calls.map((c) => c.usage?.input)), output: sumKnown(calls.map((c) => c.usage?.output)),
    cacheRead: sumKnown(calls.map((c) => c.usage?.cacheRead)), cacheWrite: sumKnown(calls.map((c) => c.usage?.cacheWrite)),
    costUSD: sumKnown(calls.map((c) => c.usage?.costUSD)), costKnown: calls.filter((c) => typeof c.usage?.costUSD === 'number').length
  }
}

/** Manifesto de uma tarefa, só com metadados. */
export function buildManifest(task: TeamTask, o: { appVersion: string | null; exportedAt?: number }): TaskManifest {
  const calls = task.calls ? task.calls.map(cleanCall) : null
  const helpers = typeof task.helpers === 'number' ? task.helpers : null
  const minutes = task.budget ? task.budget.totalMs / 60_000 : typeof task.config.teamMinutes === 'number' ? task.config.teamMinutes : null
  return {
    format: 'volitt.task-manifest', v: 1, exportedAt: o.exportedAt ?? Date.now(), app: { version: o.appVersion ?? null },
    task: {
      id: task.id, attempt: task.attempt, revision: task.revision, state: task.state, reason: task.reason ?? null, createdAt: task.createdAt, updatedAt: task.updatedAt,
      limits: { maxRounds: task.config.maxRounds, testTimeoutSec: task.config.timeoutSec, totalMinutes: minutes, maxCalls: task.budget?.maxCalls ?? null, testConfigured: !!task.config.command,
        grants: task.grants?.length ?? 0 },
      rounds: task.rounds.map((r) => ({ revision: r.revision, change: r.change ?? null, check: r.check?.status ?? null, checkReason: r.check?.reason ?? null, review: r.review?.decision ?? null })),
      helpers
    },
    calls: calls ?? [],
    totals: totalsOf(calls, helpers)
  }
}

// ---------- Reimportação ----------

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0
const int = (x: unknown): x is number => num(x) && Number.isInteger(x)
const numOrNull = (x: unknown) => x === null || num(x)
const token = (x: unknown, max = 200) => typeof x === 'string' && x.length <= max && /^[\w.:@/+[\]-]+$/.test(x)
const tokenOrNull = (x: unknown, max = 200) => x === null || token(x, max)
const code = (x: unknown) => x === null || (typeof x === 'string' && /^[a-z_]{1,60}$/.test(x))
const oneOf = <T>(list: readonly T[], x: unknown): x is T => list.includes(x as T)

function okCall(c: unknown): c is CallRecord {
  if (!isObj(c) || !int(c.n) || c.n < 1 || !oneOf(ROLES, c.role) || !int(c.round) || typeof c.retry !== 'boolean') return false
  if (!/^[a-z]{1,20}$/.test(String(c.agentKind)) || !oneOf(['local', 'ssh'] as const, c.transport)) return false
  if (!isObj(c.model) || !tokenOrNull(c.model.requested) || !tokenOrNull(c.model.observed)) return false
  if (!isObj(c.effort) || !tokenOrNull(c.effort.requested, 40) || !tokenOrNull(c.effort.observed, 40)) return false
  if (!(c.auth === null || oneOf(['subscription', 'api', 'unknown'] as const, c.auth))) return false
  if (!(c.promptHash === null || (typeof c.promptHash === 'string' && /^[0-9a-f]{64}$/.test(c.promptHash)))) return false
  if (!int(c.promptBytes) || !int(c.outputBytes) || !num(c.startedAt) || !num(c.durationMs) || !(c.waitMs === undefined || int(c.waitMs))) return false
  if (!(c.usage === null || (isObj(c.usage) && numOrNull(c.usage.input) && numOrNull(c.usage.output) && numOrNull(c.usage.cacheRead) && numOrNull(c.usage.cacheWrite)
    && numOrNull(c.usage.costUSD) && c.usage.unit === 'tokens' && c.usage.origin === 'cli'))) return false
  return oneOf(STATUSES, c.status) && code(c.cause)
}

function okRound(r: unknown): r is ManifestRound {
  return isObj(r) && int(r.revision) && (r.change === null || oneOf(['yes', 'no', 'unknown'] as const, r.change))
    && (r.check === null || oneOf(CHECKS, r.check)) && code(r.checkReason) && (r.review === null || oneOf(DECISIONS, r.review))
}

/**
 * Lê um manifesto exportado. Formato, versão e o tipo de cada campo são conferidos; o que vier a mais é descartado
 * (o resultado tem só os campos do manifesto). Qualquer problema: null.
 */
export function parseManifest(text: string): TaskManifest | null {
  let m: any
  try { m = JSON.parse(text) } catch { return null }
  if (!isObj(m) || m.format !== 'volitt.task-manifest' || m.v !== 1 || !num(m.exportedAt) || !isObj(m.app) || !tokenOrNull(m.app.version, 100)) return null
  const k = m.task
  if (!isObj(k) || !token(k.id) || !int(k.attempt) || !int(k.revision) || !oneOf(STATES, k.state) || !code(k.reason) || !num(k.createdAt) || !num(k.updatedAt)) return null
  const l = k.limits
  if (!isObj(l) || !int(l.maxRounds) || !int(l.testTimeoutSec) || !numOrNull(l.totalMinutes) || !(l.maxCalls === null || int(l.maxCalls)) || typeof l.testConfigured !== 'boolean'
    || !(l.grants === undefined || int(l.grants))) return null
  if (!Array.isArray(k.rounds) || !k.rounds.every(okRound) || !(k.helpers === null || int(k.helpers))) return null
  if (!Array.isArray(m.calls) || !m.calls.every(okCall)) return null
  const t = m.totals
  if (!isObj(t) || !['calls', 'retries', 'helpers', 'failed', 'usageKnown', 'input', 'output', 'cacheRead', 'cacheWrite', 'costUSD', 'costKnown'].every((x) => numOrNull(t[x]))) return null
  const calls = (m.calls as CallRecord[]).map(cleanCall)
  return {
    format: 'volitt.task-manifest', v: 1, exportedAt: m.exportedAt, app: { version: m.app.version },
    task: {
      id: k.id, attempt: k.attempt, revision: k.revision, state: k.state, reason: k.reason, createdAt: k.createdAt, updatedAt: k.updatedAt,
      limits: { maxRounds: l.maxRounds, testTimeoutSec: l.testTimeoutSec, totalMinutes: l.totalMinutes, maxCalls: l.maxCalls, testConfigured: l.testConfigured,
        ...(l.grants !== undefined ? { grants: l.grants } : {}) },
      rounds: (k.rounds as ManifestRound[]).map((r) => ({ revision: r.revision, change: r.change, check: r.check, checkReason: r.checkReason, review: r.review })),
      helpers: k.helpers
    },
    calls,
    totals: {
      calls: t.calls, retries: t.retries, helpers: t.helpers, failed: t.failed, usageKnown: t.usageKnown,
      input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, costUSD: t.costUSD, costKnown: t.costKnown
    }
  }
}
