// Transições da tarefa como eventos (E5 · T20). A tarefa salva é a projeção dos eventos aplicados até `seq`: o motor da
// interface, o processo principal e os testes aplicam as mesmas regras, e a mesma lista de eventos, refeita fora do
// React, dá a mesma tarefa (replay). Cada evento é conferido antes de valer: versão, tipo, tarefa, sequência, revisão,
// papel e ordem. Um evento repetido não muda nada; um evento atrasado de outra revisão ou de uma tarefa já encerrada é
// recusado (resposta atrasada não reatribui o recibo); uma decisão vale uma vez por revisão.
// Puro: nada aqui lê relógio, disco ou rede (o horário vem no evento).
import {
  canExtend, checkable, confirmTask, evaluateRound, evaluateWithoutReview, roundsAllowed, withBinding, withCandidateChanged, withCriterion, withExtension, withGrant, withLaterCheck, withOpinion,
  type Brief, type CheckRecord, type Criterion, type ReviewRecord, type TaskBinding, type TaskReason, type TaskRound, type TaskState, type TeamTask
} from './acceptance'
import type { CandidateSummary, Snapshot } from './candidate'
import type { CallRecord } from './manifest'

/** O que fica congelado no início (E1 · T06): tarefa, pasta, destino, configuração, orçamento, papéis e modo. */
export type TaskStart = Pick<TeamTask, 'id' | 'goal' | 'attempt' | 'writer' | 'reviewer' | 'cwd' | 'connectionId' | 'profileId' | 'config' | 'budget' | 'noReviewer' | 'mode' | 'owner' | 'createdAt' | 'bind'>

export type WriterReport = NonNullable<TeamTask['writerReport']>

export type TaskEventBody =
  /** Cria a tarefa, em andamento, antes do primeiro despacho. */
  | { type: 'start'; task: TaskStart }
  /** Plano entregue à implementadora e critérios com IDs estáveis. */
  | { type: 'plan'; brief: Brief; criteria: Criterion[] }
  /** Foto da pasta antes do primeiro despacho à implementadora (E2). */
  | { type: 'base'; base: Snapshot }
  /** Uma chamada de modelo da tarefa (E4 · T17), inclusive a que falhou. */
  | { type: 'call'; call: CallRecord }
  /** Nova revisão: o parecer e o teste da anterior ficam só no histórico. */
  | { type: 'round'; revision: number }
  /** A implementadora terminou a revisão: o que mudou (observado pelo app) e o relato dela (não é prova). */
  | { type: 'delivered'; revision: number; change: 'yes' | 'no' | 'unknown'; diffStat?: string; writerReport: WriterReport; candidate?: CandidateSummary }
  /** Resultado do teste (host) nesta revisão. */
  | { type: 'check'; revision: number; check: CheckRecord }
  /** Parecer da revisora automática nesta revisão. */
  | { type: 'review'; revision: number; review: ReviewRecord }
  /**
   * Decisão da rodada, calculada aqui pelas regras do contrato a partir dos fatos já registrados. O motor só informa o
   * que não está na tarefa: mesma falha e informação da rodada anterior, arquivos de teste mexidos e o conteúdo lido
   * de novo depois do parecer (after: o candidato nessa leitura).
   */
  | { type: 'decide'; revision: number; repeated: boolean; testFilesChanged: boolean; afterReview?: string | null; after?: CandidateSummary; helpers?: number }
  /** Parada sem decisão de rodada: orçamento, prazo, falha, resultado remoto perdido ou Parar (cancelled). */
  | { type: 'halt'; state: 'pending' | 'cancelled'; reason?: TaskReason; note?: string; helpers?: number }
  /** Confirmação humana da revisão mostrada no cartão (candidate = digest do que a pessoa confirmou). */
  | { type: 'confirm'; revision: number; candidate?: string }
  /** A pasta deixou de ser o candidato da tarefa (conferido ao confirmar, ao rodar o teste depois ou ao reabrir). */
  | { type: 'candidate'; revision: number; candidate: CandidateSummary }
  /** Teste rodado depois da entrega, a pedido da pessoa, na mesma revisão. */
  | { type: 'later_check'; revision: number; check: CheckRecord }
  /** REV-006: o teste pedido pela pessoa começou (tentativa); o resultado, quando vier, entra por later_check. */
  | { type: 'check_started'; revision: number; attempt: string; criterion?: number }
  /** Segunda opinião pedida pela pessoa (E5 · T22). */
  | { type: 'opinion'; revision: number; review: ReviewRecord; afterReview?: string | null; after?: CandidateSummary }
  /** Mais uma rodada pedida pela pessoa sobre os achados que ela escolheu (E5 · T21). */
  | { type: 'extend'; revision: number; corrections: string[] }
  /** Ampliação explícita pedida pela pessoa (POST-004): segunda opinião além do teto ou teste depois do prazo. */
  | { type: 'grant'; revision: number; purpose: 'opinion' | 'check' }
  /** A pessoa trocou o teste exigido por esta tarefa (revalidação de POST-001): decisão registrada, nada é confirmado. */
  | { type: 'criterion'; revision: number; command: string; timeoutSec: number; authId?: string }
  /** Tarefa anterior ao vínculo (revalidação de POST-002): a pessoa conferiu implementadora e pasta antes de corrigir. */
  | { type: 'bind'; bind: TaskBinding }
  /**
   * A correção pedida pela pessoa parou antes de ser gravada porque o destino da tarefa mudou (POST-002): pendente com o
   * motivo, sem rodada a mais. Fora do ciclo automático, só onde a correção podia ser pedida.
   */
  | { type: 'binding_drift'; revision: number; note: string }
  /** Uma tarefa mais nova da conversa passou a valer. */
  | { type: 'superseded' }
  /** O app fechou com a tarefa em andamento: estado incerto (pedir reconciliação). */
  | { type: 'interrupted' }
  /**
   * A tela que conduzia a tarefa recarregou (E5 · T23). Nada é reenviado: a tarefa fica pendente com a última revisão
   * conhecida; se a implementadora já tinha terminado esta revisão, o que ela mudou vem lido do disco (só leitura).
   */
  | { type: 'controller_lost'; revision: number; delivered?: { change: 'yes' | 'no' | 'unknown'; diffStat?: string; candidate?: CandidateSummary } }

export type TaskEventType = TaskEventBody['type']
export type TaskEvent = { v: 1; taskId: string; seq: number; at: number } & TaskEventBody

export type EventProblem =
  | 'version'        // versão do evento desconhecida
  | 'type'           // tipo desconhecido
  | 'task'           // evento de outra tarefa
  | 'exists'         // start de uma tarefa que já existe
  | 'duplicate'      // sequência já aplicada (repetição: não muda nada)
  | 'gap'            // faltou um evento antes deste
  | 'closed'         // a tarefa não está mais em andamento (resposta atrasada)
  | 'stale_revision' // evento de outra revisão
  | 'revision'       // revisão fora da ordem ou além das rodadas permitidas
  | 'order'          // fato antes do fato de que depende (ex.: parecer antes da entrega)
  | 'once'           // fato que vale uma vez por revisão (entrega, teste, parecer, decisão)
  | 'role'           // papel que esta tarefa não tem (ex.: parecer automático numa tarefa solo)
  | 'refused'        // a regra do contrato não aceita agora (ex.: confirmar com veto)

export const TASK_EVENT_TYPES: readonly TaskEventType[] = ['start', 'plan', 'base', 'call', 'round', 'delivered', 'check', 'review', 'decide', 'halt',
  'confirm', 'candidate', 'later_check', 'check_started', 'opinion', 'extend', 'grant', 'criterion', 'bind', 'binding_drift', 'superseded', 'interrupted', 'controller_lost']
const KNOWN = new Set<string>(TASK_EVENT_TYPES)
/** Fatos do ciclo automático: só valem com a tarefa em andamento. */
const LOOP = new Set<string>(['plan', 'base', 'round', 'delivered', 'check', 'review', 'decide', 'halt'])
/** Estados à espera de decisão: uma tarefa nova na mesma conversa os torna só histórico. */
export const OPEN_STATES = new Set<TaskState>(['test_passed', 'delivered', 'pending', 'interrupted'])

export interface Applied { task: TeamTask | undefined; ok: boolean; problem?: EventProblem }

/** Tarefa solo ou sem revisora autônoma: a rodada fecha sem parecer automático. */
const withoutReviewer = (t: Pick<TeamTask, 'mode' | 'noReviewer'>) => t.mode === 'solo' || !!t.noReviewer

/** REV-001: o teste foi pedido antes da última troca do teste exigido feita nesta revisão. */
const staleCriterion = (t: Pick<TeamTask, 'revision' | 'criterionChanges'>, c: CheckRecord) => {
  const changes = t.criterionChanges ?? []
  const last = changes.at(-1)
  return !!last && last.revision === t.revision && c.criterion !== changes.length
}

/** Aplica um evento à tarefa. Recusa devolve a tarefa como estava e o motivo; nada é aplicado pela metade. */
export function applyTaskEvent(t: TeamTask | undefined, ev: TaskEvent): Applied {
  const no = (problem: EventProblem): Applied => ({ task: t, ok: false, problem })
  if (!ev || typeof ev !== 'object' || ev.v !== 1) return no('version')
  if (!KNOWN.has(ev.type)) return no('type')
  if (!Number.isInteger(ev.seq) || ev.seq < 1 || typeof ev.at !== 'number') return no('order')
  if (ev.type === 'start') {
    if (t) return no(t.id === ev.task.id && (t.seq ?? 0) >= ev.seq ? 'duplicate' : 'exists')
    if (ev.seq !== 1 || ev.taskId !== ev.task.id) return no('order')
    return { task: started(ev.task, ev.at), ok: true }
  }
  if (!t || ev.taskId !== t.id) return no('task')
  const last = t.seq ?? 0
  if (ev.seq <= last) return no('duplicate')
  if (ev.seq !== last + 1) return no('gap')
  const r = transition(t, ev)
  return typeof r === 'string' ? no(r) : { task: { ...r, seq: ev.seq }, ok: true }
}

function started(s: TaskStart, at: number): TeamTask {
  return {
    v: 1, ...s, revision: 0, state: 'running', updatedAt: at, criteria: [], rounds: [], delivered: false, calls: [], helpers: 0, seq: 1
  }
}

function transition(t: TeamTask, ev: TaskEvent): TeamTask | EventProblem {
  const at = ev.at
  if (LOOP.has(ev.type) && t.state !== 'running') return 'closed'
  switch (ev.type) {
    case 'plan':
      return { ...t, brief: ev.brief, criteria: ev.criteria, updatedAt: at }
    case 'base':
      return t.revision > 0 || t.base ? 'order' : { ...t, base: ev.base, updatedAt: at }
    case 'call': {
      const calls = t.calls ?? []
      // POST-008: o fim de uma chamada iniciada substitui o recibo dela (uma tentativa, um recibo).
      const open = calls.at(-1)
      if (open?.status === 'started' && ev.call.n === open.n) {
        if (ev.call.status === 'started' || ev.call.role !== open.role || ev.call.round !== open.round) return 'order'
        return { ...t, calls: [...calls.slice(0, -1), ev.call], updatedAt: at }
      }
      if (ev.call.n !== calls.length + 1) return 'order'
      return { ...t, calls: [...calls, ev.call], updatedAt: at }
    }
    case 'round': {
      if (ev.revision !== t.revision + 1 || ev.revision > roundsAllowed(t)) return 'revision'
      if (t.revision > 0 && !t.rounds.some((r) => r.revision === t.revision)) return 'order'
      return { ...t, revision: ev.revision, delivered: false, check: undefined, review: undefined, change: undefined, diffStat: undefined, writerReport: undefined, candidate: undefined, updatedAt: at }
    }
    case 'delivered':
      if (ev.revision !== t.revision) return 'stale_revision'
      if (t.revision < 1) return 'order'
      if (t.delivered) return 'once'
      return { ...t, delivered: true, change: ev.change, diffStat: ev.diffStat, writerReport: ev.writerReport, candidate: ev.candidate, updatedAt: at }
    case 'check':
      if (ev.revision !== t.revision || ev.check.revision !== t.revision) return 'stale_revision'
      if (!t.delivered) return 'order'
      if (t.check) return 'once'
      return { ...t, check: ev.check, updatedAt: at }
    case 'review':
      if (ev.revision !== t.revision || ev.review.revision !== t.revision) return 'stale_revision'
      if (withoutReviewer(t)) return 'role'
      if (!t.delivered || !t.check) return 'order'
      if (t.review) return 'once'
      return { ...t, review: ev.review, updatedAt: at }
    case 'decide':
      if (ev.revision !== t.revision) return 'stale_revision'
      if (!t.delivered || !t.check || (!withoutReviewer(t) && !t.review)) return 'order'
      if (t.rounds.some((r) => r.revision === t.revision)) return 'once'
      return decide(t, ev, at)
    case 'halt':
      if (ev.state === 'cancelled') return { ...t, state: 'cancelled', updatedAt: at }
      if (ev.state !== 'pending') return 'refused'
      return { ...t, state: 'pending', reason: ev.reason, ...(ev.note !== undefined ? { note: ev.note } : {}), ...(ev.helpers !== undefined ? { helpers: ev.helpers } : {}), updatedAt: at }
    case 'confirm': {
      if (ev.revision !== t.revision) return 'stale_revision'
      const r = confirmTask(t, ev.revision, at, ev.candidate)
      return r.applied ? r.task : 'refused'
    }
    case 'candidate': {
      if (ev.revision !== t.revision) return 'stale_revision'
      const n = withCandidateChanged(t, ev.candidate, at)
      return n === t ? 'refused' : n
    }
    case 'later_check':
      if (ev.revision !== t.revision || ev.check.revision !== t.revision) return 'stale_revision'
      // O teste pelo cartão é sempre o que a tarefa exige (revalidação de POST-001): recibo de outro comando não entra.
      if (t.config.command && ev.check.command !== undefined && ev.check.command !== t.config.command) return 'refused'
      // REV-001: recibo pedido antes de uma troca do teste exigido nesta revisão não entra (A → B → A pede outra
      // execução), e o teste precisa ser da versão para a qual a tarefa aponta agora (concordância de candidato).
      // Um resultado desconhecido não é prova: ele pode fechar a tentativa registrada mesmo depois de uma troca do teste.
      // 4ª rodada: o recibo obsoleto da própria tentativa pendente (de antes da troca do teste ou de outra versão da pasta)
      // é consumido: a pendência fecha, o recibo fica no histórico e nada muda no teste vigente nem na confirmação. Uma
      // segunda aplicação do mesmo recibo é recusada (já está no histórico): idempotente.
      if ((staleCriterion(t, ev.check) && ev.check.status !== 'unknown') || (t.candidate?.ok && ev.check.candidate !== undefined && ev.check.candidate !== t.candidate.digest)) {
        if (t.pendingCheck && ev.check.attempt === t.pendingCheck.attempt) return { ...t, pendingCheck: undefined, supersededChecks: [...(t.supersededChecks ?? []), ev.check], updatedAt: at }
        // Rodada final: recibo recuperado do teste do ciclo (sem pedido pendente) de uma versão anterior da pasta. Fica uma
        // vez no histórico, como evidência anterior; nunca como teste desta versão. De novo: recusado.
        const known = (c: CheckRecord | undefined) => !!c && c.attempt === ev.check.attempt
        if (!t.pendingCheck && ev.check.attempt && !known(t.check) && !(t.supersededChecks ?? []).some(known) && !t.rounds.some((r) => known(r.check))) {
          return { ...t, supersededChecks: [...(t.supersededChecks ?? []), ev.check], updatedAt: at }
        }
        return 'refused'
      }
      // Revalidação: com um pedido registrado, só o resultado dessa tentativa entra (prova antiga nunca vai para um pedido
      // mais novo, nem depois de trocar e restaurar o teste exigido).
      if (t.pendingCheck && ev.check.attempt !== undefined && ev.check.attempt !== t.pendingCheck.attempt) return 'refused'
      if (!checkable(t)) return 'refused'
      {
        // REV-006: o resultado fecha a tentativa registrada.
        const done = withLaterCheck(t, ev.check)
        return t.pendingCheck ? { ...done, pendingCheck: undefined } : done
      }
    case 'check_started':
      if (ev.revision !== t.revision) return 'stale_revision'
      if (typeof ev.attempt !== 'string' || !ev.attempt) return 'refused'
      if (ev.criterion !== undefined && (!Number.isInteger(ev.criterion) || ev.criterion !== (t.criterionChanges?.length ?? 0))) return 'refused'
      return checkable(t) ? { ...t, pendingCheck: { attempt: ev.attempt, revision: ev.revision, at, criterion: t.criterionChanges?.length ?? 0 }, updatedAt: at } : 'refused'
    case 'opinion': {
      if (ev.revision !== t.revision) return 'stale_revision'
      const r = withOpinion(t, ev.review, ev.afterReview, at, ev.after)
      return r.applied ? r.task : 'refused'
    }
    case 'extend': {
      if (ev.revision !== t.revision) return 'stale_revision'
      const r = withExtension(t, ev.corrections, at)
      return r.applied ? r.task : 'refused'
    }
    case 'grant': {
      if (ev.revision !== t.revision) return 'stale_revision'
      if (ev.purpose !== 'opinion' && ev.purpose !== 'check') return 'refused'
      const r = withGrant(t, ev.purpose, at)
      return r.applied ? r.task : 'refused'
    }
    case 'criterion': {
      if (ev.revision !== t.revision) return 'stale_revision'
      const r = withCriterion(t, { command: ev.command, timeoutSec: ev.timeoutSec, authId: ev.authId }, at)
      return r.applied ? r.task : 'refused'
    }
    case 'bind': {
      const r = withBinding(t, ev.bind, at)
      return r.applied ? r.task : 'refused'
    }
    case 'binding_drift':
      if (ev.revision !== t.revision) return 'stale_revision'
      return canExtend(t) ? { ...t, state: 'pending', reason: 'binding_changed', note: ev.note, updatedAt: at } : 'refused'
    case 'superseded':
      return OPEN_STATES.has(t.state) ? { ...t, state: 'superseded', updatedAt: at } : 'refused'
    case 'interrupted':
      return t.state === 'running' ? { ...t, state: 'interrupted', updatedAt: at } : 'refused'
    case 'controller_lost': {
      if (t.state !== 'running' && t.state !== 'interrupted') return 'refused'
      if (ev.revision !== t.revision) return 'stale_revision'
      // Entrega lida do disco só quando a revisão ainda não tinha sido registrada: o que o motor já gravou vale.
      const d = ev.delivered && !t.delivered && t.revision > 0
        ? { delivered: true, change: ev.delivered.change, diffStat: ev.delivered.diffStat, candidate: ev.delivered.candidate } : {}
      return { ...t, ...d, state: 'pending', reason: 'controller_lost', note: undefined, updatedAt: at }
    }
  }
  return 'type'
}

/** Decisão da rodada pelas regras do contrato (evaluateRound / evaluateWithoutReview), com o histórico da rodada. */
function decide(t: TeamTask, ev: Extract<TaskEvent, { type: 'decide' }>, at: number): TeamTask {
  const check = t.check!, change = t.change ?? 'unknown'
  const roundsLeft = roundsAllowed(t) - t.revision
  const digest = t.candidate?.ok ? t.candidate.digest : undefined
  const helpers = ev.helpers !== undefined ? { helpers: ev.helpers } : {}
  if (withoutReviewer(t)) {
    const e = evaluateWithoutReview({ check, change, roundsLeft, repeated: ev.repeated, candidate: t.candidate, testFilesChanged: ev.testFilesChanged, chosen: t.mode === 'solo' })
    const round: TaskRound = { revision: t.revision, change, diffStat: t.diffStat || undefined, candidate: digest, check, corrections: e.corrections.length ? e.corrections : undefined }
    const rounds = [...t.rounds, round]
    if (e.next === 'continue') return { ...t, rounds, updatedAt: at }
    return { ...t, rounds, state: e.state, reason: e.reason, ...helpers, updatedAt: at }
  }
  const review = t.review!
  const e = evaluateRound({
    review, check, change, revision: t.revision, roundsLeft, repeated: ev.repeated, criteria: t.criteria,
    coverage: t.config.command ? { check: ['check'] } : {}, results: { check },
    candidate: t.candidate ? { ...t.candidate, reviewed: review.candidate } : undefined, testFilesChanged: ev.testFilesChanged,
    afterReview: ev.afterReview
  })
  const round: TaskRound = { revision: t.revision, change, diffStat: t.diffStat || undefined, candidate: digest, check, review, corrections: e.corrections.length ? e.corrections : undefined }
  const rounds = [...t.rounds, round]
  if (e.next === 'continue') return { ...t, rounds, updatedAt: at }
  return { ...t, rounds, state: e.state, reason: e.reason, note: review.status === 'valid' && review.decision === 'blocked' ? review.reason : undefined, ...helpers,
    ...(e.reason === 'changed_during_review' && ev.after ? { candidate: ev.after } : {}), updatedAt: at }
}

/** Correções da última rodada decidida: o que volta para a implementadora na próxima. */
export const pendingCorrections = (t: TeamTask) => t.rounds.find((r) => r.revision === t.revision)?.corrections ?? []

/** Monta um evento com a próxima sequência da tarefa (o chamador aplica e guarda). */
export const nextEvent = (t: Pick<TeamTask, 'id' | 'seq'> | undefined, taskId: string, body: TaskEventBody, at: number): TaskEvent =>
  ({ v: 1, taskId, seq: (t?.seq ?? 0) + 1, at, ...body }) as TaskEvent

/**
 * Refaz a tarefa a partir dos eventos, fora do React (replay). Eventos repetidos são ignorados; qualquer outra
 * recusa para o replay e volta com o evento que não valeu.
 */
export function replayTask(events: TaskEvent[], from?: TeamTask): { task: TeamTask | undefined; refused?: { ev: TaskEvent; problem: EventProblem } } {
  let task = from
  for (const ev of events) {
    const r = applyTaskEvent(task, ev)
    if (!r.ok && r.problem !== 'duplicate') return { task, refused: { ev, problem: r.problem! } }
    task = r.task
  }
  return { task }
}
