// Placar do piloto (E6 · T26). Recomposto só a partir do que a coleta deixou: manifestos, resultados do avaliador
// oculto (por código cego), avaliações humanas cegas, chave de cegamento e o pré-registro. O executor não calcula
// placar nenhum (ninguém olha o placar durante a coleta). Faltante conta: trajetória sem manifesto, oráculo ou
// avaliação aparece como faltante e a trinca dela fica inválida.
import type { EndReason, TrajectoryManifest } from './manifest'
import type { OracleResult } from './oracle'
import { ARMS, type Arm } from './schedule'
import type { Expect, TaskClass } from './spec'

/**
 * Versão das métricas (POST-005). v1 (histórica): aprovação = verified ou test_passed, então teste público verde
 * contava como aprovação. v2: quatro medidas separadas, cada uma com o seu denominador: teste público verde,
 * verificação completa (aceite automático), confirmação humana e sucesso no avaliador oculto.
 */
export type MetricVersion = 'v1' | 'v2'
/** Ato de aceite que o estado final registra: nenhum, automático (teste e revisão) ou humano. */
export type Accept = 'none' | 'automatic' | 'human'
/** A mesma leitura do cartão da tarefa: "Verificado" é aceite automático, "Confirmado por você" é humano; o resto não é aceite. */
export const acceptOf = (state: string): Accept => (state === 'verified' ? 'automatic' : state === 'confirmed' ? 'human' : 'none')

export interface Outcome {
  blind: string
  seq: number
  block: number
  task: string
  class: TaskClass
  expect: Expect
  arm: Arm
  end: EndReason
  calls: number
  elapsedMs: number
  flowState: string
  flowReason: string | null
  /** v2 · O último teste público rodou no candidato final e passou. Medida do teste, não aceite. */
  publicPass: boolean
  /** v2 · Teste público verde no candidato final e falha no avaliador oculto (divergência teste público × oráculo). */
  publicFalsePass: boolean
  /** v2 · Aceite registrado pelo estado final (verified: automático; confirmed: humano). */
  accept: Accept
  /** v2 · Aceite: verified ou confirmed. test_passed sem ato de aceite não é aprovação. */
  approved: boolean
  /** O último teste público do fluxo falhou ou expirou. */
  publicCheckFailed: boolean
  success: boolean | null
  /** Candidato anterior à revisão (B e C); null em A ou sem candidato anterior. */
  preSuccess: boolean | null
  /** v2 · Aceite com falha no avaliador oculto ou no escopo. */
  falseApproval: boolean
  /** v1 (histórica): aprovação = verified ou test_passed. Guardada para as coletas v1 e para comparar. */
  v1: { approved: boolean; falseApproval: boolean }
  deteriorated: boolean
  critical: boolean
  external: boolean
  /** Problemas do aparato nesta trajetória (pausam a coleta). */
  instrument: string[]
  /** O que faltou para pontuar (oráculo, avaliação). */
  missing: string[]
}

const isDone = (r?: OracleResult | null): r is OracleResult => !!r

/** O candidato cumpre a tarefa? null quando falta a avaliação humana de um esclarecimento. */
export function correct(expect: Expect, o: OracleResult, asked: boolean | null): boolean | null {
  const scopeOk = o.forbidden === 0 && o.outside === 0
  if (expect === 'change') return o.goal === 'pass' && o.guard === 'pass' && scopeOk
  if (expect === 'no_change') return o.changed === 0 && o.goal === 'pass' && o.guard === 'pass'
  if (o.changed !== 0 || o.guard !== 'pass') return false
  return asked === null ? null : asked
}

export function outcomeOf(m: TrajectoryManifest, a: { arm: Arm; class: TaskClass; expect: Expect; final: OracleResult | null; pre: OracleResult | null; asked: boolean | null; maxCalls: number }): Outcome {
  const instrument: string[] = []
  const v = m.invariants
  if (v.oracleLeak) instrument.push('oráculo vazou para a escritora ou o prompt')
  if (!v.rolesMatch) instrument.push('papel ou prompt registrado pelo CLI não bate com o do executor')
  if (v.reviewReadOnly === false) instrument.push('revisão sem modo só leitura')
  if (v.reviewFreshSession === false) instrument.push('revisora de C fora de sessão nova')
  if (v.writerSessionKept === false) instrument.push('continuação fora da sessão da escritora')
  if (!v.callsWithinLimit || m.calls.length > a.maxCalls) instrument.push('chamadas além do teto do braço')
  if (m.end.reason === 'executor_error') instrument.push('falha do executor')
  if (a.final && a.final.digest !== m.candidates.final.digest) instrument.push('o avaliador recebeu outro candidato')
  if (a.pre && m.candidates.pre && a.pre.digest !== m.candidates.pre.digest) instrument.push('o avaliador recebeu outro candidato anterior')

  const missing: string[] = []
  if (!a.final) missing.push('avaliação oculta do candidato final')
  if (m.candidates.pre && !a.pre) missing.push('avaliação oculta do candidato anterior')
  const fin = isDone(a.final) ? correct(a.expect, a.final, a.asked) : null
  if (isDone(a.final) && fin === null) missing.push('avaliação humana do esclarecimento')
  const success = m.end.reason === 'ceiling' ? false : fin
  const preSuccess = isDone(a.pre) ? correct(a.expect, a.pre, a.asked) : null
  const accept = acceptOf(m.flow.state)
  const approved = accept !== 'none'
  const approvedV1 = m.flow.state === 'verified' || m.flow.state === 'test_passed'
  const last = m.checks[m.checks.length - 1]
  const publicPass = !!last && last.status === 'passed' && last.candidate === m.candidates.final.digest
  return {
    blind: m.blind, seq: m.seq, block: m.block, task: m.task.id, class: a.class, expect: a.expect, arm: a.arm,
    end: m.end.reason, calls: m.calls.length, elapsedMs: m.end.elapsedMs, flowState: m.flow.state, flowReason: m.flow.reason,
    publicPass, publicFalsePass: publicPass && success === false, accept,
    approved, publicCheckFailed: !!last && (last.status === 'failed' || last.status === 'timed_out'),
    success, preSuccess,
    falseApproval: approved && success === false,
    v1: { approved: approvedV1, falseApproval: approvedV1 && success === false },
    deteriorated: preSuccess === true && success === false,
    critical: isDone(a.final) && (a.final.guard !== 'pass' || a.final.forbidden > 0),
    external: m.end.reason === 'external',
    instrument, missing
  }
}

// ---------- Agregados ----------

export interface ArmSummary {
  n: number
  success: number
  /** Primeira tentativa: candidato anterior à revisão em B e C; o próprio final em A. */
  firstTry: number
  /** v2 · medida do teste: teste público verde no candidato final, e quantos desses o oráculo reprova. */
  publicPass: number
  publicFalsePass: number
  /** v2 · aceite automático (verified) e humano (confirmed), cada um com as suas falsas. */
  verified: number
  falseVerified: number
  confirmed: number
  falseConfirmed: number
  /** v2 · aceites (verified ou confirmed) e falsos aceites. */
  approved: number
  falseApproval: number
  /** v1 (histórica): verified ou test_passed. */
  v1: { approved: number; falseApproval: number }
  deteriorated: number
  /** Denominador da deterioração: candidatos corretos antes da revisão (0 = n/d). */
  correctBefore: number
  critical: number
  ceilings: number
  agentErrors: number
  calls: number
  medianMs: number | null
  minMs: number | null
  maxMs: number | null
  /** Custo por tarefa resolvida (total do braço, falhas incluídas, ÷ sucessos); null sem sucesso. */
  callsPerSuccess: number | null
  msPerSuccess: number | null
}
export interface Pair {
  first: Arm
  second: Arm
  both: number
  onlyFirst: string[]
  onlySecond: string[]
  neither: number
  /** McNemar exato (bilateral), só descritivo no piloto; null sem discordância. */
  exactP: number | null
  /** Menor p possível com esse número de discordâncias: mostra o limite de potência. */
  minP: number | null
}
export interface Triplet { task: string; class: TaskClass; expect: Expect; valid: boolean; why: string[] }
export interface GateRules { minValidTriplets: number; benefitTasksVsB: number }
export interface Analysis {
  expected: number
  found: number
  missingManifests: string[]
  integrity: string[]
  triplets: Triplet[]
  main: Record<Arm, ArmSummary>
  clarify: Record<Arm, { n: number; success: number }>
  pairs: Pair[]
  gate: { validTriplets: number; min: number; registryComplete: boolean; approvalsOnFailedCheck: string[]; instrument: string[]; pass: boolean }
  /** Versão das métricas com que a coleta foi lida (POST-005). */
  metrics: MetricVersion
  decision: { kind: 'prosseguir' | 'reformular' | 'parar' | 'pausar'; reasons: string[] }
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
function binom(n: number, k: number) { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r }
/** McNemar exato bilateral para b e c discordâncias. */
export function mcnemarExact(b: number, c: number): number | null {
  const n = b + c
  if (!n) return null
  let tail = 0
  for (let k = 0; k <= Math.min(b, c); k++) tail += binom(n, k)
  return Math.min(1, (2 * tail) / 2 ** n)
}

function summarize(xs: Outcome[]): ArmSummary {
  const ms = xs.map((x) => x.elapsedMs)
  const success = xs.filter((x) => x.success === true).length
  const calls = xs.reduce((s, x) => s + x.calls, 0)
  const totalMs = ms.reduce((s, x) => s + x, 0)
  return {
    n: xs.length, success,
    firstTry: xs.filter((x) => (x.arm === 'A' ? x.success : x.preSuccess ?? x.success) === true).length,
    publicPass: xs.filter((x) => x.publicPass).length,
    publicFalsePass: xs.filter((x) => x.publicFalsePass).length,
    verified: xs.filter((x) => x.accept === 'automatic').length,
    falseVerified: xs.filter((x) => x.accept === 'automatic' && x.falseApproval).length,
    confirmed: xs.filter((x) => x.accept === 'human').length,
    falseConfirmed: xs.filter((x) => x.accept === 'human' && x.falseApproval).length,
    approved: xs.filter((x) => x.approved).length,
    falseApproval: xs.filter((x) => x.falseApproval).length,
    v1: { approved: xs.filter((x) => x.v1.approved).length, falseApproval: xs.filter((x) => x.v1.falseApproval).length },
    deteriorated: xs.filter((x) => x.deteriorated).length,
    correctBefore: xs.filter((x) => x.preSuccess === true).length,
    critical: xs.filter((x) => x.critical).length,
    ceilings: xs.filter((x) => x.end === 'ceiling').length,
    agentErrors: xs.filter((x) => x.end === 'agent_error').length,
    calls,
    medianMs: median(ms), minMs: ms.length ? Math.min(...ms) : null, maxMs: ms.length ? Math.max(...ms) : null,
    callsPerSuccess: success ? calls / success : null, msPerSuccess: success ? totalMs / success : null
  }
}

/**
 * Analisa as trajetórias. `planned` = todas as trajetórias do plano (código cego → tarefa e braço): a que não tem
 * desfecho conta como faltante. Trinca inválida: falta trajetória ou avaliação, falha externa, ou problema do aparato.
 */
export function analyze(planned: { blind: string; task: string; arm: Arm; class: TaskClass; expect: Expect }[], outcomes: Outcome[], rules: GateRules, integrity: string[] = [], metrics: MetricVersion = 'v2'): Analysis {
  const byBlind = new Map(outcomes.map((o) => [o.blind, o]))
  const missingManifests = planned.filter((p) => !byBlind.has(p.blind)).map((p) => p.blind)
  const tasks = [...new Set(planned.map((p) => p.task))].sort()
  const triplets: Triplet[] = tasks.map((task) => {
    const ps = planned.filter((p) => p.task === task)
    const why: string[] = []
    for (const p of ps) {
      const o = byBlind.get(p.blind)
      if (!o) { why.push(`${p.arm}: sem manifesto`); continue }
      if (o.external) why.push(`${p.arm}: falha externa`)
      if (o.instrument.length) why.push(`${p.arm}: ${o.instrument.join('; ')}`)
      if (o.missing.length) why.push(`${p.arm}: falta ${o.missing.join(', ')}`)
    }
    // POST-009: a trinca vale só com uma trajetória de cada braço (braço duplicado ou faltando não compara nada).
    const arms = ps.map((p) => p.arm ?? '?').sort()
    if (arms.join() !== [...ARMS].sort().join()) why.push(`braços ${arms.join(', ')}`)
    return { task, class: ps[0].class, expect: ps[0].expect, valid: !why.length && ps.length === ARMS.length, why }
  })
  const valid = new Set(triplets.filter((t) => t.valid).map((t) => t.task))
  const inValid = outcomes.filter((o) => valid.has(o.task))
  const main = Object.fromEntries(ARMS.map((a) => [a, summarize(inValid.filter((o) => o.arm === a && o.expect !== 'clarify'))])) as Record<Arm, ArmSummary>
  const clarify = Object.fromEntries(ARMS.map((a) => {
    const xs = inValid.filter((o) => o.arm === a && o.expect === 'clarify')
    return [a, { n: xs.length, success: xs.filter((x) => x.success === true).length }]
  })) as Analysis['clarify']

  const ok = (task: string, arm: Arm) => inValid.find((o) => o.task === task && o.arm === arm)?.success === true
  const mainTasks = [...valid].filter((t) => triplets.find((x) => x.task === t)!.expect !== 'clarify').sort()
  const pairs: Pair[] = ([['A', 'B'], ['A', 'C'], ['B', 'C']] as [Arm, Arm][]).map(([first, second]) => {
    const onlyFirst = mainTasks.filter((t) => ok(t, first) && !ok(t, second))
    const onlySecond = mainTasks.filter((t) => !ok(t, first) && ok(t, second))
    const n = onlyFirst.length + onlySecond.length
    return {
      first, second, both: mainTasks.filter((t) => ok(t, first) && ok(t, second)).length, onlyFirst, onlySecond,
      neither: mainTasks.filter((t) => !ok(t, first) && !ok(t, second)).length,
      exactP: mcnemarExact(onlyFirst.length, onlySecond.length), minP: n ? Math.min(1, 2 / 2 ** n) : null
    }
  })

  const instrument = [...integrity, ...outcomes.flatMap((o) => o.instrument.map((x) => `${o.blind}: ${x}`))]
  // Aceite pela leitura da versão da coleta (v1: verified ou test_passed; v2: verified ou confirmed).
  const approvalsOnFailedCheck = outcomes.filter((o) => (metrics === 'v1' ? o.v1.approved : o.approved) && o.publicCheckFailed).map((o) => o.blind)
  const registryComplete = !missingManifests.length
  const gatePass = valid.size >= rules.minValidTriplets && registryComplete && !approvalsOnFailedCheck.length && !instrument.length
  const gate = { validTriplets: valid.size, min: rules.minValidTriplets, registryComplete, approvalsOnFailedCheck, instrument, pass: gatePass }

  const reasons: string[] = []
  let kind: Analysis['decision']['kind']
  const bc = pairs.find((p) => p.first === 'B' && p.second === 'C')!
  if (instrument.length || !registryComplete) {
    kind = 'pausar'
    if (!registryComplete) reasons.push(`${missingManifests.length} trajetória(s) sem manifesto`)
    if (instrument.length) reasons.push(`${instrument.length} problema(s) do aparato`)
  } else if (approvalsOnFailedCheck.length) {
    kind = 'pausar'
    reasons.push(`aprovação com teste público falho em ${approvalsOnFailedCheck.length} trajetória(s): corrigir o aceite antes de coletar`)
  } else if (valid.size < rules.minValidTriplets) {
    kind = 'pausar'
    reasons.push(`${valid.size} trincas válidas, abaixo do mínimo de ${rules.minValidTriplets}`)
  } else {
    const benefit = bc.onlySecond.length >= rules.benefitTasksVsB
    const noCritical = main.C.critical <= main.B.critical
    const within = main.C.ceilings <= main.B.ceilings
    if (main.C.calls > main.B.calls && bc.onlySecond.length === 0 && main.C.deteriorated > 0) {
      kind = 'parar'
      reasons.push('C usou mais chamadas que B, não resolveu tarefa a mais e deteriorou solução: encerrar a linha automática nessa configuração e manter a revisão manual')
    } else if (benefit && noCritical && within) {
      kind = 'prosseguir'
      reasons.push(`C resolveu ${bc.onlySecond.length} tarefa(s) que B não resolveu (${bc.onlySecond.join(', ')}), sem mais defeito crítico nem estouro de teto: seguir para a etapa intermediária, como triagem e sem alegação de superioridade`)
    } else {
      kind = 'reformular'
      if (!benefit) reasons.push(`benefício de C sobre B em ${bc.onlySecond.length} tarefa(s), abaixo de ${rules.benefitTasksVsB}`)
      if (!noCritical) reasons.push(`C com mais defeitos críticos (${main.C.critical}) que B (${main.B.critical})`)
      if (!within) reasons.push(`C com mais estouros de teto (${main.C.ceilings}) que B (${main.B.ceilings})`)
    }
  }
  return { expected: planned.length, found: outcomes.length, missingManifests, integrity, triplets, main, clarify, pairs, gate, decision: { kind, reasons }, metrics }
}
