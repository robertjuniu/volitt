// Controle dos testes do projeto no processo principal (REV-006). A tela que pediu um teste pode recarregar no meio; o
// processo do teste continua aqui. Este registro liga cada teste à tarefa, à revisão, ao candidato e à tentativa, para:
// - um segundo pedido da mesma tarefa e revisão, enquanto o primeiro roda, receber o resultado dele (nunca um segundo
//   processo do mesmo teste);
// - a tela recarregada listar o que estava rodando ou terminou e recuperar o resultado, sem rodar de novo;
// - uma tentativa nova, depois que a anterior terminou (e a tela reconciliou), rodar normalmente.
// Puro (sem Electron): o main liga os canais check:run, check:active e check:attach.
import type { CheckRunResult } from '../shared/acceptance'

/**
 * De que tarefa é o teste: id, revisão e a tentativa (um id novo a cada pedido da pessoa ou do ciclo). criterion: quantas
 * trocas do teste exigido a tarefa tinha no pedido (REV-001), para o recibo recuperado depois da recarga dizer o mesmo.
 */
export interface CheckTaskRef { id: string; revision: number; attempt: string; criterion?: number }

/** O que a tela recarregada vê de um teste: em andamento (sem resultado) ou terminado (com o resultado). */
export interface CheckRunInfo {
  task: CheckTaskRef; expect?: string; startedAt: number; running: boolean; result?: CheckRunResult; endedAt?: number
  /** Identificador de parada do processo (shell:stop): a tela recarregada usa o mesmo para o Parar alcançar o teste. */
  stopId?: string
}

interface Entry extends CheckRunInfo { promise: Promise<CheckRunResult> }

const ID = /^[\w.:-]{1,200}$/
/** Referência de tarefa bem formada (o pedido vem da tela: forma conferida antes de valer). */
export const isCheckTaskRef = (r: unknown): r is CheckTaskRef => !!r && typeof r === 'object'
  && typeof (r as CheckTaskRef).id === 'string' && ID.test((r as CheckTaskRef).id)
  && Number.isInteger((r as CheckTaskRef).revision) && (r as CheckTaskRef).revision >= 0
  && typeof (r as CheckTaskRef).attempt === 'string' && ID.test((r as CheckTaskRef).attempt)
  && ((r as CheckTaskRef).criterion === undefined || (Number.isInteger((r as CheckTaskRef).criterion) && (r as CheckTaskRef).criterion! >= 0))

export class CheckRuns {
  private runs = new Map<string, Entry>()
  // Campos declarados e atribuídos no construtor (sem propriedade de parâmetro): o Node roda .ts só removendo tipos.
  private keep: number
  private now: () => number
  constructor(keep = 50, now: () => number = Date.now) {
    this.keep = keep
    this.now = now
  }

  private static key = (t: CheckTaskRef) => `${t.id}#${t.revision}`

  /**
   * Roda (ou junta) o teste de uma tarefa. Sem referência de tarefa: roda direto (pedido antigo). Com ela:
   * - teste da mesma tarefa e revisão ainda rodando: devolve o resultado dele (joined), sem outro processo;
   * - a mesma tentativa já terminou: devolve o mesmo resultado (pedido repetido não roda de novo);
   * - tentativa nova depois do fim da anterior: roda.
   */
  async run(task: CheckTaskRef | undefined, expect: string | undefined, exec: () => Promise<CheckRunResult>, stopId?: string): Promise<CheckRunResult & { joined?: boolean; owner?: CheckTaskRef }> {
    if (!isCheckTaskRef(task)) return exec()
    const k = CheckRuns.key(task)
    const cur = this.runs.get(k)
    if (cur && (cur.running || cur.task.attempt === task.attempt)) {
      const r = await cur.promise
      // A identidade do resultado é a da tentativa que de fato rodou (owner), nunca a do pedido que se juntou a ela.
      return { ...r, joined: true, owner: { ...cur.task } }
    }
    const entry: Entry = { task: { ...task }, ...(expect ? { expect } : {}), ...(stopId ? { stopId } : {}), startedAt: this.now(), running: true, promise: Promise.resolve() as unknown as Promise<CheckRunResult> }
    entry.promise = (async () => {
      let r: CheckRunResult
      try { r = await exec() } catch (err: any) { r = { status: 'unknown', reason: 'error', detail: String(err?.message ?? err) } }
      entry.running = false; entry.result = r; entry.endedAt = this.now()
      return r
    })()
    this.runs.delete(k)
    this.runs.set(k, entry)
    this.prune()
    return entry.promise
  }

  /** Testes que a tela recarregada precisa conhecer: os que rodam e os terminados que ainda estão guardados. */
  active(): CheckRunInfo[] {
    return [...this.runs.values()].map((e) => ({ task: { ...e.task }, ...(e.expect ? { expect: e.expect } : {}), startedAt: e.startedAt, running: e.running,
      ...(e.result ? { result: e.result } : {}), ...(e.endedAt !== undefined ? { endedAt: e.endedAt } : {}), ...(e.stopId ? { stopId: e.stopId } : {}) }))
  }

  /** Espera o teste da tarefa e revisão (null: este processo não conhece; por exemplo, o app reiniciou). */
  attach(taskId: string, revision: number): Promise<CheckRunResult> | null {
    return this.runs.get(`${taskId}#${revision}`)?.promise ?? null
  }

  /** Guarda só os mais recentes que já terminaram (os que rodam nunca saem). */
  private prune() {
    const done = [...this.runs.entries()].filter(([, e]) => !e.running)
    for (const [k] of done.slice(0, Math.max(0, done.length - this.keep))) this.runs.delete(k)
  }
}
