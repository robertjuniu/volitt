// Diário das execuções (E5 · T23). O processo principal é dono de cada execução de agente: cada evento ganha um número
// de sequência e fica guardado, com limite, enquanto a execução vive. Se a tela recarregar no meio, a tela nova pede a
// lista das execuções e retoma cada uma do ponto em que a mensagem salva parou (snapshot + sequência), sem rodar nada
// de novo. A execução cujo fim a tela original recebeu sai do diário; a de uma tela que sumiu fica até a nova confirmar.
// Puro (sem Electron): o main liga os eventos do runner e os canais do IPC.
import type { AgentEvent, RunResult } from '../shared/types'

export interface RunMeta {
  runId: string
  /** Conversa e lado (`<conversa>:<0|1>`). */
  paneKey: string
  /** Mensagem da resposta na conversa (para a tela nova achar onde continuar). */
  msgId?: string
  /** Tarefa da Equipe dona da execução, se houver: papel e revisão da chamada. */
  task?: RunTask
  /** O que o registro da chamada precisa e só o main viu (pedido, tamanho, hash, início). Nunca o texto. */
  call?: RunCallInfo
}
export interface RunTask { id: string; role: 'plan' | 'writer' | 'review'; revision: number }
export interface RunCallInfo { agentKind: string; transport: 'local' | 'ssh'; model: string | null; effort: string | null; promptHash: string | null; promptBytes: number; startedAt: number }
export interface RunInfo extends RunMeta {
  /** Último número de sequência emitido. */
  seq: number
  /** Primeiro número ainda guardado (os anteriores saíram pelo limite). */
  first: number
  /** Fim da execução, quando já terminou. */
  done?: RunResult
  /** Quando terminou (relógio de parede). */
  endedAt?: number
}
export interface Attached { events: { seq: number; ev: AgentEvent }[]; gap: boolean; done?: RunResult }

interface Entry extends RunInfo { events: { seq: number; ev: AgentEvent; size: number }[]; bytes: number; orphan: boolean }

/** Tamanho aproximado de um evento (texto dominante), para o limite de memória. */
const sizeOf = (ev: AgentEvent) => {
  try { return JSON.stringify(ev).length } catch { return 1000 }
}

export class RunJournal {
  private runs = new Map<string, Entry>()
  private readonly maxEvents: number
  private readonly maxBytes: number
  private readonly keepDone: number

  constructor(o: { maxEvents?: number; maxBytes?: number; keepDone?: number } = {}) {
    this.maxEvents = o.maxEvents ?? 5000
    this.maxBytes = o.maxBytes ?? 4_000_000
    this.keepDone = o.keepDone ?? 20
  }

  start(m: RunMeta): void {
    this.runs.set(m.runId, { ...m, seq: 0, first: 1, events: [], bytes: 0, orphan: false })
  }

  /** Guarda o evento e devolve o número dele (0 = execução desconhecida). */
  push(runId: string, ev: AgentEvent): number {
    const r = this.runs.get(runId)
    if (!r || r.done) return 0
    const seq = ++r.seq
    const size = sizeOf(ev)
    r.events.push({ seq, ev, size })
    r.bytes += size
    // Limite por execução: os mais antigos saem; quem retomar antes deles fica sabendo que há um buraco.
    while (r.events.length > this.maxEvents || (r.bytes > this.maxBytes && r.events.length > 1)) {
      const out = r.events.shift()!
      r.bytes -= out.size
      r.first = out.seq + 1
    }
    return seq
  }

  /** A tela que pediu estas execuções sumiu (recarga, travamento): o fim delas espera a tela nova. */
  orphanAll(): string[] {
    const ids: string[] = []
    for (const r of this.runs.values()) if (!r.done) { r.orphan = true; ids.push(r.runId) }
    return ids
  }

  /**
   * Fim da execução. Com a tela original viva, ela recebeu o resultado: sai do diário. Órfã: fica para a tela nova
   * (as mais antigas saem depois de `keepDone`) e devolve true (o main avisa a tela atual).
   */
  finish(runId: string, result: RunResult, now = Date.now()): boolean {
    const r = this.runs.get(runId)
    if (!r) return false
    if (!r.orphan) { this.runs.delete(runId); return false }
    r.done = result
    r.endedAt = now
    const ended = [...this.runs.values()].filter((x) => x.done).sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    for (const x of ended.slice(0, Math.max(0, ended.length - this.keepDone))) this.runs.delete(x.runId)
    return true
  }

  isOrphan(runId: string): boolean { return !!this.runs.get(runId)?.orphan }

  /** Execuções que a tela pode retomar: as vivas e as órfãs que terminaram sem ninguém ver. */
  active(): RunInfo[] {
    return [...this.runs.values()].map(({ runId, paneKey, msgId, task, call, seq, first, done, endedAt }) =>
      ({ runId, paneKey, msgId, task, call, seq, first, ...(done ? { done, endedAt } : {}) }))
  }

  /** Eventos depois de `afterSeq`; gap = parte deles já saiu pelo limite (a tela avisa e continua do que há). */
  attach(runId: string, afterSeq: number): Attached | null {
    const r = this.runs.get(runId)
    if (!r) return null
    return { events: r.events.filter((e) => e.seq > afterSeq).map(({ seq, ev }) => ({ seq, ev })), gap: afterSeq + 1 < r.first, ...(r.done ? { done: r.done } : {}) }
  }

  /** A tela nova recebeu o fim: a execução sai do diário. */
  ack(runId: string): void {
    const r = this.runs.get(runId)
    if (r?.done) this.runs.delete(runId)
  }
}
