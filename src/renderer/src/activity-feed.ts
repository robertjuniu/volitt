// Monta o conteúdo da aba Atividade: cada resposta de um agente vira um grupo com as ações dela,
// e o que muda o rumo da conversa (repasses, testes, resultado da Equipe, avisos) vira um cartão em destaque.
import { t } from '../../shared/i18n'
import type { AgentDef } from '../../shared/types'
import type { Conversation, Msg } from './state'
import { taskHeadline } from './task-view'

export type Kind = 'cmd' | 'file' | 'search' | 'think' | 'other'
export interface Row { id: string; ts: number; kind: Kind; label: string; detail?: string; ok?: boolean; running?: boolean; images?: string[] }
export interface Group { type: 'group'; id: string; ts: number; side: 0 | 1; name: string; rows: Row[]; summary: string; failed: number; running: boolean }
export interface Highlight { type: 'event'; id: string; ts: number; side?: 0 | 1; title: string; detail?: string; ok?: boolean }
export type Entry = Group | Highlight

const textOf = (m: Msg) => m.parts.map((x) => (x.k === 'text' ? x.text : '')).join(' ').trim()
const base = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

/**
 * Tipo e rótulo curto de uma ferramenta, a partir do título que cada adaptador monta
 * ("Bash · npm test", "Read · C:\x\a.ts", "Comando · ls", "File /c:/x/a.ts", "git status"…).
 */
export function classify(title: string): { kind: Kind; label: string } {
  const m = title.match(/^([\w-]+) · (.+)$/s)
  if (m) {
    const [, name, arg] = m
    if (/^(Bash|Comando|PowerShell|Shell|Run|Exec)$/i.test(name)) return { kind: 'cmd', label: arg }
    if (/^(Read|Write|Edit|MultiEdit|NotebookEdit|File)$/i.test(name)) return { kind: 'file', label: base(arg) }
    if (/^(Grep|Glob|Busca|Search|WebSearch|WebFetch)$/i.test(name)) return { kind: 'search', label: arg }
    return { kind: 'other', label: title }
  }
  const file = title.match(/^File (.+)$/)
  if (file) return { kind: 'file', label: base(file[1]) }
  if (/^([a-z]:[\\/]|\/[\w.~-])/i.test(title)) return { kind: 'file', label: base(title) }
  if (/^Arquivos alterados/.test(title)) return { kind: 'file', label: title }
  if (/^(git|npm|npx|pnpm|yarn|node|python3?|pip|cargo|go|ls|dir|cd|cat|echo|mkdir|rm|cp|mv|curl|gh|[A-Z][a-z]+-[A-Z]\w*|\$\w)\b/.test(title)) return { kind: 'cmd', label: title }
  return { kind: 'other', label: title }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? t(one) : t(many, { n }))

/** "3 comandos · 2 arquivos · pensou 2×". */
export function summarize(rows: Row[]) {
  const n = (k: Kind) => rows.filter((r) => r.kind === k).length
  return [
    n('cmd') && plural(n('cmd'), '1 comando', '{n} comandos'),
    n('file') && plural(n('file'), '1 arquivo', '{n} arquivos'),
    n('search') && plural(n('search'), '1 busca', '{n} buscas'),
    n('other') && plural(n('other'), '1 ação', '{n} ações'),
    n('think') && t('pensou {n}×', { n: n('think') })
  ].filter(Boolean).join(' · ')
}

/** Grupos por resposta e cartões em destaque, em ordem de horário. */
export function activityFeed(conv: Conversation, _agents: AgentDef[]): Entry[] {
  // Item 4: o nome é o gravado na fala. Fala antiga, sem autor gravado, mostra o rótulo neutro: o agente que ocupa o
  // lado hoje pode não ser quem falou, e nada é inferido.
  const unknown = t('Agente (autor não registrado)')
  const out: Entry[] = []
  conv.panes.forEach((pane, idx) => {
    const i = idx as 0 | 1
    for (const m of pane.messages) {
      if (m.from === 'peer') out.push({ type: 'event', id: m.id, ts: m.ts, side: i, title: `${m.peer ?? unknown} → ${m.agent ?? unknown}`, detail: textOf(m) })
      else if (m.from === 'agent') {
        const rows: Row[] = []
        for (const [n, p] of m.parts.entries()) {
          if (p.k === 'tool') {
            const c = p.id === '__log' ? { kind: 'other' as const, label: t('avisos da CLI') } : classify(p.title || t('ferramenta'))
            rows.push({ id: `${m.id}-${n}`, ts: m.ts, ...c, ok: p.status === 'error' ? false : undefined, running: p.status === 'running' && m.status === 'streaming',
              images: p.images, detail: [p.detail, p.output].filter(Boolean).join('\n\n') || undefined })
          }
          if (p.k === 'thinking' && p.text.trim()) rows.push({ id: `${m.id}-${n}`, ts: m.ts, kind: 'think', label: t('raciocínio'), detail: p.text.trim() })
        }
        if (rows.length) out.push({ type: 'group', id: m.id, ts: m.ts, side: i, name: m.agent ?? unknown, rows, summary: summarize(rows),
          failed: rows.filter((r) => r.ok === false).length, running: m.status === 'streaming' })
      }
      else if (m.from === 'app' && m.status !== 'error') {
        for (const [n, p] of m.parts.entries()) {
          if (p.k === 'text') out.push({ type: 'event', id: `${m.id}-${n}`, ts: m.ts, title: p.text })
          if (p.k === 'summary') out.push({ type: 'event', id: `${m.id}-${n}`, ts: m.ts, ok: true, title: p.decision,
            detail: p.items.map((it) => `${it.label}\n${it.values.map((v) => `• ${v}`).join('\n')}`).join('\n\n') })
          if (p.k === 'check') out.push({ type: 'event', id: `${m.id}-${n}`, ts: m.ts, side: i, ok: p.ok, title: p.title, detail: p.output })
          if (p.k === 'task') {
            const task = conv.tasks?.find((x) => x.id === p.taskId)
            const h = task ? taskHeadline(task) : null
            out.push({ type: 'event', id: `${m.id}-${n}`, ts: m.ts, title: h ? `${t('Tarefa')} · ${h.title}` : t('Tarefa sem registro'),
              ok: h?.tone === 'ok' ? true : h?.tone === 'bad' ? false : undefined, detail: task ? [task.goal, h?.lead].filter(Boolean).join('\n\n') : undefined })
          }
        }
      }
    }
  })
  // O mesmo aviso vai para os dois lados: mostra uma vez só.
  return out.sort((a, b) => a.ts - b.ts).filter((e, k, arr) => e.type === 'group'
    || !arr.slice(0, k).some((o) => o.type === 'event' && o.title === e.title && Math.abs(o.ts - e.ts) < 3000))
}
