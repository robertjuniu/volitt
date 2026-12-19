// Manifesto de uma trajetória do piloto (E6 · T25). Só metadados: IDs opacos, hashes, tamanhos, tempos, estados e
// causas. Nunca o texto do objetivo, dos prompts, das respostas ou do diff, nem caminhos da máquina: esses ficam nos
// artefatos privados da coleta. O braço também não entra: fica na chave de cegamento, separada.
import type { CheckStatus, Decision, TaskState } from '../../../src/shared/acceptance'
import type { CallStatus } from '../../../src/shared/manifest'

export type PilotRole = 'writer' | 'self_review' | 'review' | 'correction'
/** completed: o fluxo chegou ao fim; ceiling: teto de tempo; agent_error: a CLI falhou; external: causa externa
 *  (auth, quota, missing, model_unavailable); executor_error: falha do aparato (pausa a coleta). */
export type EndReason = 'completed' | 'ceiling' | 'agent_error' | 'external' | 'executor_error'

export interface PilotCall {
  n: number
  role: PilotRole
  session: 'new' | 'resume'
  readOnly: boolean
  agentKind: string
  model: { requested: string | null; observed: string | null }
  promptHash: string
  promptBytes: number
  outputBytes: number
  durationMs: number
  status: CallStatus
  /** Classe da falha (auth, quota, missing, other…); nunca o texto. */
  cause: string | null
  /** Uso informado pela CLI (simulado no ensaio: origem 'simulated'). */
  usage: { input: number | null; output: number | null; origin: 'simulated' | 'cli' } | null
  /** Parecer lido pelo app nas chamadas de revisão. */
  review: { status: 'valid' | 'invalid'; decision: Decision | null; problem: string | null; findings: number } | null
  /** O que o CLI registrou do próprio lado: papel inferido dos argumentos, vazamento do oráculo e mesma sessão. */
  seen: { role: PilotRole | null; leak: boolean | null; promptMatches: boolean | null } | null
}
export interface PilotCheck {
  /** Chamada depois da qual o teste rodou. */
  after: number
  revision: number
  status: CheckStatus
  reason: string | null
  exitCode: number | null
  durationMs: number | null
  /** Digest do candidato em que o teste rodou (igual antes e depois). */
  candidate: string | null
  outputHash: string | null
}
export interface CandidateRef { digest: string; changed: number; patchHash: string | null; patchBytes: number }

export interface TrajectoryManifest {
  format: 'volitt.pilot-trajectory'
  v: 1
  /** Hash do pré-registro (JSON canônico). */
  prereg: string
  runId: string
  simulated: true
  blind: string
  task: { id: string; hash: string }
  block: number
  seq: number
  /** 1 na coleta; repetição autorizada é outra tentativa e guarda a original. */
  attempt: number
  /** Impressão do ambiente do bloco (app, commit, node, plataforma, CLI simulado, tarefas). */
  env: string
  limits: { maxCalls: number; ceilingMs: number; nominalMs: number; checkTimeoutSec: number }
  startedAt: number
  calls: PilotCall[]
  checks: PilotCheck[]
  candidates: { pre: CandidateRef | null; final: CandidateRef }
  flow: { state: TaskState; reason: string | null }
  end: { reason: EndReason; elapsedMs: number; cause: string | null }
  invariants: {
    oracleLeak: boolean
    /** O papel que o CLI deduziu dos argumentos é o papel que o executor pediu, em todas as chamadas. */
    rolesMatch: boolean
    reviewReadOnly: boolean | null
    reviewFreshSession: boolean | null
    writerSessionKept: boolean | null
    callsWithinLimit: boolean
    helpers: 0
  }
}

const ROLES: PilotRole[] = ['writer', 'self_review', 'review', 'correction']
const ENDS: EndReason[] = ['completed', 'ceiling', 'agent_error', 'external', 'executor_error']
const STATUSES: CallStatus[] = ['ok', 'error', 'stopped', 'deadline', 'uncertain']
const CHECKS: CheckStatus[] = ['not_configured', 'passed', 'failed', 'timed_out', 'cancelled', 'unknown', 'not_run']
const STATES: TaskState[] = ['running', 'verified', 'test_passed', 'delivered', 'answered', 'vetoed', 'pending', 'confirmed', 'cancelled', 'interrupted', 'superseded']
const DECISIONS: Decision[] = ['accept', 'revise', 'blocked']

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const keys = (o: Record<string, any>, ks: string[]) => Object.keys(o).length === ks.length && ks.every((k) => k in o)
const int = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0
const hex = (x: unknown) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
const code = (x: unknown) => x === null || (typeof x === 'string' && /^[a-z_]{1,60}$/.test(x))
const token = (x: unknown) => typeof x === 'string' && /^[\w.:@+-]{1,80}$/.test(x)
const orNull = (f: (x: unknown) => boolean) => (x: unknown) => x === null || f(x)
const bool = (x: unknown) => typeof x === 'boolean'
const oneOf = <T>(list: readonly T[]) => (x: unknown) => list.includes(x as T)

function okCall(c: unknown): boolean {
  if (!isObj(c) || !keys(c, ['n', 'role', 'session', 'readOnly', 'agentKind', 'model', 'promptHash', 'promptBytes', 'outputBytes', 'durationMs', 'status', 'cause', 'usage', 'review', 'seen'])) return false
  if (!int(c.n) || c.n < 1 || !oneOf(ROLES)(c.role) || !oneOf(['new', 'resume'])(c.session) || !bool(c.readOnly) || !/^[a-z]{1,20}$/.test(String(c.agentKind))) return false
  if (!isObj(c.model) || !keys(c.model, ['requested', 'observed']) || !orNull(token)(c.model.requested) || !orNull(token)(c.model.observed)) return false
  if (!hex(c.promptHash) || !int(c.promptBytes) || !int(c.outputBytes) || !num(c.durationMs) || !oneOf(STATUSES)(c.status) || !code(c.cause)) return false
  if (!(c.usage === null || (isObj(c.usage) && keys(c.usage, ['input', 'output', 'origin']) && orNull(int)(c.usage.input) && orNull(int)(c.usage.output) && oneOf(['simulated', 'cli'])(c.usage.origin)))) return false
  if (!(c.review === null || (isObj(c.review) && keys(c.review, ['status', 'decision', 'problem', 'findings']) && oneOf(['valid', 'invalid'])(c.review.status)
    && orNull(oneOf(DECISIONS))(c.review.decision) && code(c.review.problem) && int(c.review.findings)))) return false
  return c.seen === null || (isObj(c.seen) && keys(c.seen, ['role', 'leak', 'promptMatches']) && orNull(oneOf(ROLES))(c.seen.role) && orNull(bool)(c.seen.leak) && orNull(bool)(c.seen.promptMatches))
}
const okCheck = (c: unknown) => isObj(c) && keys(c, ['after', 'revision', 'status', 'reason', 'exitCode', 'durationMs', 'candidate', 'outputHash'])
  && int(c.after) && int(c.revision) && oneOf(CHECKS)(c.status) && code(c.reason) && (c.exitCode === null || Number.isInteger(c.exitCode))
  && orNull(num)(c.durationMs) && orNull(hex)(c.candidate) && orNull(hex)(c.outputHash)
const okCand = (c: unknown) => isObj(c) && keys(c, ['digest', 'changed', 'patchHash', 'patchBytes']) && hex(c.digest) && int(c.changed) && orNull(hex)(c.patchHash) && int(c.patchBytes)

/** Lê um manifesto: formato, versão, cada campo e nada a mais. Qualquer problema devolve o motivo. */
export function parseTrajectory(text: string): { ok: true; manifest: TrajectoryManifest } | { ok: false; problem: string } {
  let m: any
  try { m = JSON.parse(text) } catch { return { ok: false, problem: 'JSON inválido' } }
  const fail = (problem: string) => ({ ok: false as const, problem })
  if (!isObj(m) || m.format !== 'volitt.pilot-trajectory' || m.v !== 1) return fail('formato ou versão')
  if (!keys(m, ['format', 'v', 'prereg', 'runId', 'simulated', 'blind', 'task', 'block', 'seq', 'attempt', 'env', 'limits', 'startedAt', 'calls', 'checks', 'candidates', 'flow', 'end', 'invariants'])) return fail('campos a mais ou faltando')
  if (!hex(m.prereg) || !token(m.runId) || m.simulated !== true || !/^J[0-9a-f]{6}$/.test(String(m.blind))) return fail('identificação')
  if (!isObj(m.task) || !keys(m.task, ['id', 'hash']) || !/^[LXR]\d{1,2}$/.test(String(m.task.id)) || !hex(m.task.hash)) return fail('tarefa')
  if (!int(m.block) || !int(m.seq) || !int(m.attempt) || m.attempt < 1 || !hex(m.env) || !num(m.startedAt)) return fail('posição ou ambiente')
  const l = m.limits
  if (!isObj(l) || !keys(l, ['maxCalls', 'ceilingMs', 'nominalMs', 'checkTimeoutSec']) || !int(l.maxCalls) || !num(l.ceilingMs) || !num(l.nominalMs) || !int(l.checkTimeoutSec)) return fail('limites')
  if (!Array.isArray(m.calls) || !m.calls.every(okCall)) return fail('chamadas')
  if (m.calls.some((c: PilotCall, i: number) => c.n !== i + 1)) return fail('numeração das chamadas')
  if (!Array.isArray(m.checks) || !m.checks.every(okCheck)) return fail('testes')
  if (!isObj(m.candidates) || !keys(m.candidates, ['pre', 'final']) || !(m.candidates.pre === null || okCand(m.candidates.pre)) || !okCand(m.candidates.final)) return fail('candidatos')
  if (!isObj(m.flow) || !keys(m.flow, ['state', 'reason']) || !oneOf(STATES)(m.flow.state) || !code(m.flow.reason)) return fail('estado do fluxo')
  if (!isObj(m.end) || !keys(m.end, ['reason', 'elapsedMs', 'cause']) || !oneOf(ENDS)(m.end.reason) || !num(m.end.elapsedMs) || !code(m.end.cause)) return fail('término')
  const v = m.invariants
  if (!isObj(v) || !keys(v, ['oracleLeak', 'rolesMatch', 'reviewReadOnly', 'reviewFreshSession', 'writerSessionKept', 'callsWithinLimit', 'helpers'])
    || !bool(v.oracleLeak) || !bool(v.rolesMatch) || !orNull(bool)(v.reviewReadOnly) || !orNull(bool)(v.reviewFreshSession) || !orNull(bool)(v.writerSessionKept)
    || !bool(v.callsWithinLimit) || v.helpers !== 0) return fail('invariantes')
  return { ok: true, manifest: m as TrajectoryManifest }
}
