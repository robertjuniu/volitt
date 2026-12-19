// Lista de tarefas mostrada no painel e na agenda.
export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'))
}
