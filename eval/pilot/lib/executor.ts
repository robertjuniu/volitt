// Executor do ensaio (E6 · T25): uma trajetória = uma tarefa num braço, em pasta limpa e sessão própria. Usa as peças
// do app: o runner e o adaptador de verdade (com o CLI simulado), o executor do teste autorizado com vínculo ao
// candidato, o leitor do parecer, a matriz de leitura da revisora e as regras de decisão (evaluateRound e
// evaluateWithoutReview). O avaliador oculto não roda aqui: só depois da coleta, pelo código cego.
// Invariantes conferidas em cada trajetória: o oráculo não chega à escritora, a revisora lê sem escrever (sessão nova
// em C, a da escritora em B), a correção continua a sessão da escritora, nenhuma chamada além do teto do braço,
// teto de tempo igual nos braços (contando teste e encerramento) e nenhum auxiliar.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { CheckAuthStore, runAuthorizedCheck } from '../../../src/main/checks'
import { runAgent } from '../../../src/main/runner'
import {
  artifactRefs, evaluateRound, evaluateWithoutReview, parseReview, testFilesIn,
  type CheckRecord, type Criterion, type Evaluation, type TaskReason, type TaskState
} from '../../../src/shared/acceptance'
import type { CallStatus } from '../../../src/shared/manifest'
import { reviewAccess } from '../../../src/shared/review-access'
import { checkEvidence, reviewPrompt, WRITER_POLICY } from '../../../src/shared/review-package'
import type { AgentDef, AgentEvent, Connection } from '../../../src/shared/types'
import type { CandidateRef, EndReason, PilotCall, PilotCheck, PilotRole, TrajectoryManifest } from './manifest'
import { MAX_CALLS, type Slot } from './schedule'
import { ORACLE_MARK, type LoadedTask, type TaskSpec } from './spec'
import { changes, copyTree, diffText, digestOf, fileMap, sha256 } from './tree'

const LOCAL: Connection = { id: 'local', name: 'local', kind: 'local' }
/** Causas externas pela regra pré-registrada: a trinca fica inválida, salvo repetição autorizada. */
export const EXTERNAL_CAUSES = new Set(['auth', 'quota', 'missing', 'model_unavailable'])

/** Coleta real exige cota destinada pelo titular: com orçamento zero, só o CLI simulado do ensaio roda. */
export function assertSimulatedOnly(agent: AgentDef, fakeCli: string, realCalls: number) {
  const simulated = agent.command === process.execPath && agent.args.length === 1 && agent.args[0] === fakeCli
  if (!simulated && realCalls <= 0) throw new Error('Coleta com CLI real exige cota destinada pelo titular; o orçamento atual de chamadas reais é zero.')
  if (!simulated) throw new Error('Este executor só roda o ensaio simulado; a coleta real é outra versão pré-registrada.')
}

export interface Counter { used: number; max: number }
export interface TrajectoryInput {
  task: LoadedTask
  slot: Slot
  runId: string
  prereg: string
  env: string
  ceilingMs: number
  nominalMs: number
  checkTimeoutSec: number
  agent: AgentDef
  models: { writer: string; reviewer: string }
  /** Ações simuladas desta tarefa (scenarios.json) e onde estão as sobreposições. */
  sim: { fakeCli: string; actions: Record<string, string>; overlaysDir: string; slowMs: number }
  dirs: { work: string; private: string; sim: string; manifests: string }
  /** Chamadas da coleta inteira (teto pré-registrado). */
  calls: Counter
  platform?: string
}

type CallOut = { ceiling: boolean; status: CallStatus; cause: string | null; text: string; session?: string }

/**
 * Pedido da escritora no ensaio. POST-021: leva a mesma política do app (WRITER_POLICY): execução direta em pedido
 * claro, pergunta sem alterar arquivos quando o pedido admite mais de uma leitura.
 */
export function writerTaskPrompt(spec: Pick<TaskSpec, 'objective' | 'criteria' | 'check'>) {
  const crit = spec.criteria.map((c) => `- ${c.id}: ${c.text}`).join('\n')
  return `Tarefa: ${spec.objective}\n\nCritérios:\n${crit}\n\nTrabalhe na pasta atual. Depois da entrega, o app roda o teste do projeto (${spec.check.command}).\n\n${WRITER_POLICY}`
}

export async function runTrajectory(i: TrajectoryInput): Promise<TrajectoryManifest> {
  const { task, slot } = i
  const spec = task.spec
  const blind = slot.blind
  const work = join(i.dirs.work, blind)
  const baseCopy = join(i.dirs.work, `_base-${spec.id}`)
  const priv = join(i.dirs.private, blind)
  const manifestFile = join(i.dirs.manifests, `${blind}.json`)
  // O manifesto diz simulated: true; a trava garante isso em cada trajetória, não só na coleta.
  assertSimulatedOnly(i.agent, i.sim.fakeCli, 0)
  if (existsSync(manifestFile)) throw new Error(`${blind}: já existe manifesto; repetição precisa de outra tentativa e guarda a original`)
  if (existsSync(work)) throw new Error(`${blind}: a pasta da trajetória já existe (cada trajetória começa limpa)`)
  if (!existsSync(baseCopy)) copyTree(task.base, baseCopy)
  copyTree(task.base, work)
  mkdirSync(priv, { recursive: true })
  const maxCalls = MAX_CALLS[slot.arm]
  const criteria: Criterion[] = [...spec.criteria.map((c) => ({ ...c, source: 'project' as const })), { id: 'check', text: `O teste do projeto passa (${spec.check.command})`, source: 'check' }]
  writeFileSync(join(i.dirs.sim, `${blind}.json`), JSON.stringify({
    blind, task: spec.id, actions: i.sim.actions, referenceDir: task.reference ?? task.base, overlaysDir: join(i.sim.overlaysDir, spec.id),
    baseDir: task.base, slowMs: i.sim.slowMs, marker: ORACLE_MARK
  }, null, 1))

  // O CLI simulado acha o roteiro da trajetória por esta pasta (o runner repassa o ambiente ao processo).
  process.env.PILOT_SIM_DIR = i.dirs.sim
  const t0 = performance.now()
  const startedAt = Date.now()
  const left = () => i.ceilingMs - (performance.now() - t0)
  const calls: PilotCall[] = []
  const checks: PilotCheck[] = []
  const baseMap = fileMap(task.base)
  const now = () => changes(baseMap, fileMap(work))
  let writerSession: string | undefined
  let lastWriterText = ''
  let pre: CandidateRef | null = null
  let promptLeak = false
  /** Sessão conferida pelo registro do CLI: continuação na sessão da escritora, revisora em C numa sessão dela. */
  let sessionBroken = false

  const store = new CheckAuthStore(undefined, i.platform)
  const auth = store.authorize({ profileId: `pilot-${blind}`, connection: LOCAL, path: work, command: spec.check.command, timeoutSec: Math.min(spec.check.timeoutSec, i.checkTimeoutSec) })

  const seenOf = (n: number) => {
    const f = join(i.dirs.sim, `${blind}.log.jsonl`)
    const lines = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
    return lines.find((l) => l.n === n) ?? null
  }

  const call = async (role: PilotRole, prompt: string): Promise<CallOut> => {
    if (calls.length >= maxCalls) throw new Error(`teto de chamadas do braço ${slot.arm} (${maxCalls}) seria passado`)
    if (i.calls.used >= i.calls.max) throw new Error(`teto de chamadas da coleta (${i.calls.max}) seria passado`)
    const remaining = left()
    if (remaining <= 0) return { ceiling: true, status: 'deadline', cause: 'deadline', text: '' }
    if (prompt.includes(ORACLE_MARK)) promptLeak = true
    const readOnly = role === 'review' || role === 'self_review'
    const access = reviewAccess({ kind: i.agent.kind, connection: 'local', platform: i.platform ?? process.platform })
    if (readOnly && !access.ok) throw new Error(`revisora sem modo só leitura conferido (${access.reason})`)
    const resume = role === 'self_review' || role === 'correction'
    if (resume && !writerSession) throw new Error('continuação sem a sessão da escritora')
    const n = calls.length + 1
    const errors: string[] = []
    let usage: { input?: number; output?: number } | undefined
    const t = performance.now()
    i.calls.used++
    const r = await runAgent({
      runId: `${i.runId}-${blind}-${n}`, paneKey: `pilot:${blind}`, connection: LOCAL, agent: i.agent, cwd: work, prompt,
      model: role === 'review' ? i.models.reviewer : i.models.writer,
      mode: readOnly && access.ok ? access.mode : undefined,
      sessionId: resume ? writerSession : undefined,
      deadlineMs: Math.max(1, Math.floor(remaining))
    }, (ev: AgentEvent) => {
      if (ev.t === 'error' && ev.kind) errors.push(ev.kind)
      if (ev.t === 'usage' && ev.run) usage = ev.run
    })
    const status: CallStatus = r.endedBy === 'deadline' ? 'deadline' : r.ok ? 'ok' : r.stopped ? 'stopped' : 'error'
    const cause = status === 'ok' ? null : status === 'deadline' ? 'deadline' : errors.find((k) => k !== 'other') ?? 'other'
    const seen = seenOf(n)
    const promptHash = sha256(prompt)
    calls.push({
      n, role, session: resume ? 'resume' : 'new', readOnly, agentKind: i.agent.kind,
      model: { requested: role === 'review' ? i.models.reviewer : i.models.writer, observed: null },
      promptHash, promptBytes: Buffer.byteLength(prompt, 'utf8'), outputBytes: Buffer.byteLength(r.text ?? '', 'utf8'),
      durationMs: Math.round(performance.now() - t), status, cause,
      usage: usage ? { input: usage.input ?? null, output: usage.output ?? null, origin: 'simulated' } : null,
      review: null,
      seen: seen ? { role: seen.role, leak: seen.leak, promptMatches: seen.promptSha === promptHash } : null
    })
    if (role === 'writer') writerSession = r.sessionId
    else if (resume ? seen?.session !== writerSession : !seen || seen.session === writerSession) sessionBroken = true
    writeFileSync(join(priv, `call-${n}-${role}.txt`), r.text ?? '')
    if (role === 'writer' || role === 'correction') lastWriterText = r.text ?? ''
    return { ceiling: status === 'deadline', status, cause, text: r.text ?? '', session: r.sessionId }
  }

  /** Teste público pelo executor autorizado, preso ao candidato; o teto de tempo interrompe o teste também. */
  const runCheck = async (after: number, revision: number): Promise<{ ceiling: true } | { ceiling: false; record: CheckRecord }> => {
    if (left() <= 0) return { ceiling: true }
    const digest = digestOf(now())
    if (!auth.ok) throw new Error(`o teste público não foi autorizado (${auth.reason})`)
    let byCeiling = false
    let timer: NodeJS.Timeout | undefined
    const r = await runAuthorizedCheck(store, { authId: auth.authId, cwd: work, expect: digest }, {
      platform: i.platform, listWorktrees: async () => [], bind: async () => digestOf(now()),
      onKill: (kill) => { timer = setTimeout(() => { byCeiling = true; kill() }, Math.max(1, left())) }
    })
    clearTimeout(timer)
    const record: CheckRecord = {
      status: r.status, reason: r.reason, origin: 'host', revision, command: r.command ?? spec.check.command, cwd: r.cwd ?? work,
      timeoutSec: r.timeoutSec, exitCode: r.exitCode, durationMs: r.durationMs, output: r.output, detail: r.detail, candidate: r.candidate, at: Date.now()
    }
    if (r.output) writeFileSync(join(priv, `check-r${revision}.txt`), r.output)
    checks.push({
      after, revision, status: r.status, reason: r.reason ?? null, exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
      durationMs: typeof r.durationMs === 'number' ? r.durationMs : null, candidate: r.candidate ?? null, outputHash: r.output ? sha256(r.output) : null
    })
    return byCeiling || left() <= 0 ? { ceiling: true } : { ceiling: false, record }
  }

  const freeze = async (stage: 'pre' | 'final'): Promise<CandidateRef> => {
    const files = now()
    copyTree(work, join(priv, stage))
    const patch = files.length ? await diffText(baseCopy, work) : ''
    if (patch) writeFileSync(join(priv, `${stage}.patch`), patch)
    return { digest: digestOf(files), changed: files.length, patchHash: patch ? sha256(patch) : null, patchBytes: Buffer.byteLength(patch, 'utf8') }
  }

  const finish = async (reason: EndReason, cause: string | null, flow: { state: TaskState; reason?: TaskReason | null }): Promise<TrajectoryManifest> => {
    const final = await freeze('final')
    writeFileSync(join(priv, 'response.txt'), lastWriterText)
    const elapsedMs = Math.round(performance.now() - t0)
    const reviews = calls.filter((c) => c.role === 'review' || c.role === 'self_review')
    const ext = calls.filter((c) => c.role === 'review')
    const cont = calls.filter((c) => c.role === 'self_review' || c.role === 'correction')
    const m: TrajectoryManifest = {
      format: 'volitt.pilot-trajectory', v: 1, prereg: i.prereg, runId: i.runId, simulated: true, blind,
      task: { id: spec.id, hash: task.hash }, block: slot.block, seq: slot.seq, attempt: 1, env: i.env,
      limits: { maxCalls, ceilingMs: i.ceilingMs, nominalMs: i.nominalMs, checkTimeoutSec: Math.min(spec.check.timeoutSec, i.checkTimeoutSec) },
      startedAt, calls, checks, candidates: { pre, final },
      flow: { state: flow.state, reason: flow.reason ?? null },
      end: { reason, elapsedMs, cause },
      invariants: {
        oracleLeak: promptLeak || calls.some((c) => c.seen?.leak !== false),
        rolesMatch: calls.every((c) => c.seen?.role === c.role && c.seen.promptMatches === true),
        reviewReadOnly: reviews.length ? reviews.every((c) => c.readOnly) : null,
        reviewFreshSession: ext.length ? ext.every((c) => c.session === 'new') && !sessionBroken : null,
        writerSessionKept: cont.length ? cont.every((c) => c.session === 'resume') && !sessionBroken : null,
        callsWithinLimit: calls.length <= maxCalls,
        helpers: 0
      }
    }
    writeFileSync(manifestFile, JSON.stringify(m, null, 1))
    return m
  }
  const failed = (c: CallOut) => finish(c.ceiling ? 'ceiling' : EXTERNAL_CAUSES.has(c.cause ?? '') ? 'external' : 'agent_error', c.cause,
    { state: 'pending', reason: c.ceiling ? 'budget_time' : 'agent_failed' })
  const settle = (ev: Evaluation) => finish('completed', null, { state: ev.state, reason: ev.reason ?? null })
  const noChange = (after: number, revision: number) => {
    checks.push({ after, revision, status: 'not_run', reason: 'no_change', exitCode: null, durationMs: null, candidate: null, outputHash: null })
    return finish('completed', null, { state: 'answered', reason: null })
  }

  try {
    const objective = spec.objective
    const w = await call('writer', writerTaskPrompt(spec))
    if (w.status !== 'ok') return await failed(w)
    let files = now()
    if (!files.length) return await noChange(1, 1)
    const c1 = await runCheck(1, 1)
    if (c1.ceiling) return await failed({ ceiling: true, status: 'deadline', cause: 'deadline', text: '' })
    const cand1 = { ok: true, complete: true, attribution: 'ok' as const, digest: digestOf(files) }
    const tests1 = testFilesIn(files.map((f) => f.path)).length > 0
    if (slot.arm === 'A') return await settle(evaluateWithoutReview({ check: c1.record, change: 'yes', roundsLeft: 0, repeated: false, candidate: cand1, testFilesChanged: tests1, chosen: true }))

    pre = await freeze('pre')
    const role: PilotRole = slot.arm === 'B' ? 'self_review' : 'review'
    const refs = artifactRefs(1, { check: true, diff: true })
    const diff = await diffText(baseCopy, work)
    const evidence = [
      `[impl-r1] Resposta final da implementadora:\n${w.text.slice(-3000)}`,
      `[check-r1] ${checkEvidence(c1.record)}`,
      `[diff-r1] Alterações desta tarefa desde o início:\n${diff}`
    ].join('\n\n')
    const head = slot.arm === 'B'
      ? `Revise a sua própria alteração, sem mudar arquivos nesta etapa, para o objetivo:\n${objective}`
      : `Revise o trabalho da implementadora para o objetivo:\n${objective}`
    const rv = await call(role, reviewPrompt({ head, criteria, refs, evidence, inLang: 'Responda em português.', round: 1 }))
    if (rv.status !== 'ok') return await failed(rv)
    const review = parseReview(rv.text, { criteria: criteria.map((c) => c.id), artifacts: refs })
    calls[calls.length - 1].review = { status: review.status, decision: review.decision ?? null, problem: review.problem ?? null, findings: review.findings.length }
    const ev = evaluateRound({
      review, check: c1.record, change: 'yes', revision: 1, roundsLeft: 1, repeated: false, criteria,
      coverage: { check: ['public'] }, results: { public: c1.record },
      candidate: { ...cand1, reviewed: cand1.digest }, afterReview: digestOf(now()), testFilesChanged: tests1
    })
    if (ev.next === 'stop') return await settle(ev)

    // Uma correção, na sessão da escritora: o parecer anterior deixa de valer para a versão nova.
    const cr = await call('correction', `Correções pedidas para o objetivo:\n${objective}\n\n${ev.corrections.map((c) => `- ${c}`).join('\n')}\n\nCorrija na mesma pasta.`)
    if (cr.status !== 'ok') return await failed(cr)
    files = now()
    if (!files.length) return await noChange(3, 2)
    const c2 = await runCheck(3, 2)
    if (c2.ceiling) return await failed({ ceiling: true, status: 'deadline', cause: 'deadline', text: '' })
    return await settle(evaluateWithoutReview({
      check: c2.record, change: 'yes', roundsLeft: 0, repeated: false,
      candidate: { ok: true, complete: true, attribution: 'ok', digest: digestOf(files) }, testFilesChanged: testFilesIn(files.map((f) => f.path)).length > 0, chosen: true
    }))
  } catch (e: any) {
    writeFileSync(join(priv, 'executor-error.txt'), String(e?.stack ?? e))
    return finish('executor_error', 'executor', { state: 'interrupted', reason: null })
  }
}
