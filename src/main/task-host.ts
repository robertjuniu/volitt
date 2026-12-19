// Cópia das tarefas da Equipe no processo principal (E5 · T23). A tela aplica cada evento da tarefa (task-events) e manda
// a projeção para cá; o main guarda a de maior sequência. Se a tela recarregar ou travar antes de gravar o histórico,
// a tela nova recebe esta cópia e sabe quais tarefas este processo viu (recarga) e quais não (o app reiniciou).
// Puro (sem Electron): o main liga os canais.
import type { TeamTask } from '../shared/acceptance'

export interface HostedTask { convId: string; task: TeamTask }

export class TaskHost {
  private tasks = new Map<string, HostedTask>()
  private readonly max: number

  constructor(max = 100) { this.max = max }

  /**
   * Guarda a projeção se for mais nova que a conhecida (sequência maior). Uma cópia atrasada (sequência igual ou menor)
   * ou de outra conversa para a mesma tarefa é recusada.
   */
  put(convId: string, task: TeamTask): boolean {
    const seq = task.seq ?? 0
    const cur = this.tasks.get(task.id)
    if (cur && (cur.convId !== convId || (cur.task.seq ?? 0) >= seq)) return false
    this.tasks.delete(task.id)
    this.tasks.set(task.id, { convId, task })
    // Limite: as mais antigas saem primeiro (Map guarda a ordem de inserção; a atualizada vai para o fim).
    while (this.tasks.size > this.max) this.tasks.delete(this.tasks.keys().next().value!)
    return true
  }

  snapshot(): HostedTask[] { return [...this.tasks.values()] }
}
