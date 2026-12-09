// Importa conversas e projetos de outros apps (Claude Code, Codex e o app Antigravity) para continuar no Volitt.
// Só leitura: nada é alterado nos dados dos outros apps.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ImportConv, ImportMsg, ImportProject, ImportResult, ImportScan } from '../shared/types'
import { pbStrings } from './protobuf'

let H = homedir()
let LA = process.env.LOCALAPPDATA ?? join(H, 'AppData', 'Local')
/** Raízes onde os outros apps guardam conversas. Os testes apontam para pastas sintéticas; null volta ao padrão. */
export function setImportRoots(r: { home: string; localAppData?: string } | null) {
  H = r?.home ?? homedir()
  LA = r?.localAppData ?? process.env.LOCALAPPDATA ?? join(H, 'AppData', 'Local')
}
/** Contagem do que foi lido: linhas reconhecidas e ilegíveis, para dizer se o formato é conhecido. */
interface Tally { origin: string | null; lines: number; bad: number; recognized: number }
const tally = (): Tally => ({ origin: null, lines: 0, bad: 0, recognized: 0 })
const formatOf = (t: Tally): ImportResult['format'] =>
  !t.origin ? 'ausente' : !t.recognized ? 'desconhecido' : t.bad ? 'parcial' : 'ok'
const safe = <T>(f: () => T, d: T): T => { try { return f() } catch { return d } }
const ls = (d: string) => safe(() => readdirSync(d), [] as string[])
// Pastas que o próprio Volitt (ou testes) criou não entram na lista.
const noise = (cwd: string) => /[\\/]Volitt[\\/]conversas[\\/]|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i.test(cwd)
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + '…' : t)

/** Lê um JSONL linha a linha (há arquivos de mais de 1 GB) e para quando `each` devolver false. */
function eachLine(file: string, each: (line: string) => boolean | void): Promise<void> {
  return new Promise((res) => {
    const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
    rl.on('line', (l) => { if (each(l) === false) rl.close() })
    rl.on('close', () => res())
    rl.on('error', () => res())
  })
}
const parse = (l: string) => safe(() => JSON.parse(l), null as any)

// ---------- Claude Code ----------

/** Títulos que o app Claude (desktop) deu às sessões do Claude Code. */
function claudeDesktopTitles(): Map<string, { title: string; archived: boolean }> {
  const out = new Map<string, { title: string; archived: boolean }>()
  for (const inst of ls(join(LA, 'Claude-Data'))) {
    const base = join(LA, 'Claude-Data', inst, 'claude-code-sessions')
    for (const acc of ls(base)) for (const org of ls(join(base, acc))) for (const f of ls(join(base, acc, org))) {
      if (!/^local_.*\.json$/.test(f)) continue
      const j = safe(() => JSON.parse(readFileSync(join(base, acc, org, f), 'utf8')), null as any)
      if (j?.cliSessionId && j.title) out.set(j.cliSessionId, { title: j.title, archived: !!j.isArchived })
    }
  }
  return out
}

const claudeText = (content: any): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : ''
// Mensagens do usuário que são do sistema (comandos, avisos, retorno de ferramenta) não são conversa.
const claudeSystemish = (t: string) => !t.trim() || /^\s*<(command-|local-command|system-reminder|bash-|task-notification)/.test(t) || t.startsWith('Caveat:')

async function scanClaude(): Promise<ImportConv[]> {
  const titles = claudeDesktopTitles()
  const root = join(H, '.claude', 'projects')
  const out: ImportConv[] = []
  for (const dir of ls(root)) for (const f of ls(join(root, dir))) {
    if (!f.endsWith('.jsonl')) continue
    const file = join(root, dir, f), id = f.slice(0, -6)
    let cwd = '', first = ''
    await eachLine(file, (l) => {
      const j = parse(l)
      if (!j) return
      if (!cwd && typeof j.cwd === 'string') cwd = j.cwd
      if (!first && j.type === 'user' && !j.isMeta) { const t = claudeText(j.message?.content); if (!claudeSystemish(t)) first = t }
      return !(cwd && first)
    })
    if (!cwd || noise(cwd) || !first) continue
    const t = titles.get(id)
    if (t?.archived) continue
    out.push({ source: 'claude', id, title: clip(t?.title ?? first.replace(/\s+/g, ' ').trim(), 80), cwd, updatedAt: safe(() => statSync(file).mtimeMs, 0), origin: file })
  }
  return out
}

async function claudeMessages(id: string, tl: Tally): Promise<ImportMsg[]> {
  const root = join(H, '.claude', 'projects')
  const dir = ls(root).find((d) => existsSync(join(root, d, id + '.jsonl')))
  if (!dir) return []
  tl.origin = join(root, dir, id + '.jsonl')
  const msgs: ImportMsg[] = []
  await eachLine(tl.origin, (l) => {
    if (!l.trim()) return
    tl.lines++
    const j = parse(l)
    if (!j || typeof j !== 'object') { tl.bad++; return }
    if (typeof j.type === 'string') tl.recognized++
    if (j.isSidechain || j.isMeta || (j.type !== 'user' && j.type !== 'assistant')) return
    const t = claudeText(j.message?.content).trim()
    if (!t || (j.type === 'user' && claudeSystemish(t))) return
    const from = j.type === 'user' ? 'user' : 'agent', ts = Date.parse(j.timestamp) || 0
    const last = msgs[msgs.length - 1]
    // Respostas do Claude vêm em vários pedaços seguidos: junta num balão só.
    if (last && last.from === 'agent' && from === 'agent') last.text += '\n\n' + t
    else msgs.push({ from, text: t, ts })
  })
  return msgs
}

// ---------- Codex ----------

function codexRollouts(): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string) => {
    for (const e of ls(d)) {
      const p = join(d, e)
      if (e.endsWith('.jsonl')) { const m = /([0-9a-f-]{36})\.jsonl$/i.exec(e); if (m) out.set(m[1], p) } else if (!e.includes('.')) walk(p)
    }
  }
  walk(join(H, '.codex', 'sessions'))
  return out
}

async function scanCodex(): Promise<{ conversations: ImportConv[]; projects: ImportProject[] }> {
  const names = new Map<string, { name: string; at: number }>()
  for (const l of safe(() => readFileSync(join(H, '.codex', 'session_index.jsonl'), 'utf8'), '').split('\n')) {
    const j = parse(l)
    if (j?.id) names.set(j.id, { name: j.thread_name, at: Date.parse(j.updated_at) || 0 })
  }
  const state = safe(() => JSON.parse(readFileSync(join(H, '.codex', '.codex-global-state.json'), 'utf8')), {} as any)
  const projects: ImportProject[] = Object.values(state['local-projects'] ?? {}).map((p: any) => ({ source: 'codex', id: p.id, name: p.name, path: p.rootPaths?.[0] ?? '' }))
  // As conversas podem apontar para o ID novo do projeto (app-server): traduz de volta para o ID do projeto local.
  const legacyOf = new Map<string, string>()
  for (const byHost of Object.values(state['app-server-project-id-by-legacy-project-id-by-host'] ?? {}) as Record<string, string>[])
    for (const [legacy, id] of Object.entries(byHost)) legacyOf.set(id, legacy)
  const assigned = state['thread-project-assignments'] ?? {}
  const under = (cwd: string, root: string) => !!root && cwd.toLowerCase().startsWith(root.toLowerCase())
  const projectOf = (id: string, cwd: string) => {
    const p = assigned[id]?.projectId
    if (p) return legacyOf.get(p) ?? p
    return projects.find((x) => under(cwd, x.path))?.id
  }
  const files = codexRollouts()
  const conversations: ImportConv[] = []
  for (const [id, { name, at }] of names) {
    const file = files.get(id)
    if (!file || !name) continue
    let cwd = ''
    await eachLine(file, (l) => { const j = parse(l); if (j?.type === 'session_meta') cwd = j.payload?.cwd ?? ''; return false })
    if (noise(cwd)) continue
    conversations.push({ source: 'codex', id, title: clip(name, 80), cwd, updatedAt: at || safe(() => statSync(file).mtimeMs, 0), project: projectOf(id, cwd), origin: file })
  }
  return { conversations, projects }
}

async function codexMessages(id: string, tl: Tally): Promise<ImportMsg[]> {
  const file = codexRollouts().get(id)
  if (!file) return []
  tl.origin = file
  const msgs: ImportMsg[] = []
  await eachLine(file, (l) => {
    if (!l.trim()) return
    tl.lines++
    // Filtro barato antes do JSON: arquivos enormes, só interessam as mensagens. Linha que nem começa como objeto é ilegível.
    if (!l.startsWith('{')) { tl.bad++; return }
    if (l.startsWith('{"timestamp"')) tl.recognized++
    if (!l.startsWith('{"timestamp"') || !l.slice(0, 200).includes('"response_item"') || !l.slice(0, 300).includes('"payload":{"type":"message"')) return
    const j = parse(l), p = j?.payload
    if (!j) { tl.bad++; return }
    if (!p || (p.role !== 'user' && p.role !== 'assistant')) return
    const t = (p.content ?? []).map((c: any) => c.text ?? '').join('\n').trim()
    // Contexto que o Codex injeta como "user" (AGENTS.md, ambiente, página aberta) não é conversa.
    if (!t || (p.role === 'user' && (/^\s*</.test(t) || /^# AGENTS\.md/.test(t)))) return
    const from = p.role === 'user' ? 'user' : 'agent', last = msgs[msgs.length - 1]
    if (last && last.from === 'agent' && from === 'agent') last.text += '\n\n' + t
    else msgs.push({ from, text: t, ts: Date.parse(j.timestamp) || 0 })
  })
  return msgs
}

/** Banco SQLite só para leitura (node:sqlite do Electron); null se não abrir. Nunca grava nem cria arquivo ao lado. */
function openDb(file: string): any {
  try {
    if (!existsSync(file)) return null
    const mod = (process as any).getBuiltinModule?.('node:sqlite') ?? (typeof require === 'function' ? require('node:sqlite') : null)
    return mod ? new mod.DatabaseSync(file, { readOnly: true }) : null
  } catch { return null }
}

/** Resumos das conversas do app Antigravity (título, pasta, data). */
function agySummaries(dir: string): Map<string, { title: string; cwd: string; updatedAt: number }> {
  const map = new Map<string, { title: string; cwd: string; updatedAt: number }>()
  const db = openDb(join(H, '.gemini', dir, 'conversation_summaries.db'))
  if (!db) return map
  try {
    for (const r of db.prepare('select conversation_id as id, title, workspace_uris as w, last_modified_time as t from conversation_summaries').all() as any[]) {
      const uri = (() => { try { return JSON.parse(r.w)?.[0] } catch { return undefined } })()
      const cwd = typeof uri === 'string' && uri.startsWith('file:') ? decodeURIComponent(uri.replace(/^file:\/\/\/?/, '')).replace(/\//g, '\\') : ''
      map.set(r.id, { title: r.title ?? '', cwd, updatedAt: Date.parse(String(r.t).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) || 0 })
    }
  } catch { /* esquema diferente: segue sem */ } finally { db.close() }
  return map
}

// ---------- Antigravity (app) ----------
// Cada conversa do app é um SQLite em ~/.gemini/antigravity/conversations/<id>.db; os passos são protobuf.
// Sem o esquema, varremos os campos de texto: passo 14 = mensagem do usuário (campo 19.2), 15 = resposta (20.1).

const appDir = () => join(H, '.gemini', 'antigravity', 'conversations')

function agyAppMessages(id: string, limit = Infinity, tl: Tally = tally()): ImportMsg[] {
  if (!/^[\w-]+$/.test(id)) return []
  const file = join(appDir(), `${id}.db`)
  if (!existsSync(file)) return []
  tl.origin = file
  const db = openDb(file)
  if (!db) return []
  const msgs: ImportMsg[] = []
  try {
    for (const r of db.prepare('select step_type as t, step_payload as p from steps where step_type in (14, 15) order by idx').all() as any[]) {
      tl.lines++; tl.recognized++
      const strs = r.p ? safe(() => pbStrings(new Uint8Array(r.p)), null) : null
      const text = strs?.find(([p]) => p === (r.t === 14 ? '.19.2' : '.20.1'))?.[1]?.trim()
      if (!text) { tl.bad++; continue }
      msgs.push({ from: r.t === 14 ? 'user' : 'agent', text, ts: 0 })
      if (msgs.length >= limit) break
    }
  } catch { /* esquema desconhecido: nada reconhecido */ } finally { db.close() }
  return msgs
}

function scanAgyApp(): ImportConv[] {
  if (!existsSync(appDir())) return []
  const sums = agySummaries('antigravity')
  return readdirSync(appDir()).filter((n) => n.endsWith('.db')).map((n) => {
    const id = n.slice(0, -3), meta = sums.get(id)
    const title = meta?.title || agyAppMessages(id, 1)[0]?.text || 'Sem título'
    return { source: 'agy-app' as const, id, title: clip(title.replace(/\s+/g, ' '), 80), cwd: meta?.cwd ?? '', updatedAt: meta?.updatedAt || statSync(join(appDir(), n)).mtimeMs, origin: join(appDir(), n) }
  })
}

// ---------- API ----------

export async function scanImports(): Promise<ImportScan> {
  const [claude, codex] = await Promise.all([scanClaude().catch(() => []), scanCodex().catch(() => ({ conversations: [], projects: [] }))])
  const app = (() => { try { return scanAgyApp() } catch { return [] } })()
  return { projects: codex.projects, conversations: [...claude, ...codex.conversations, ...app].sort((a, b) => b.updatedAt - a.updatedAt) }
}

/**
 * Histórico para mostrar no Volitt (as últimas 300 mensagens), com a origem lida e se o formato foi reconhecido.
 * Só leitura: a origem nunca é alterada, nem quando o formato é desconhecido.
 */
export async function importMessages(source: ImportConv['source'], id: string): Promise<ImportResult> {
  const tl = tally()
  const m = await (source === 'claude' ? claudeMessages(id, tl) : source === 'codex' ? codexMessages(id, tl) : Promise.resolve(agyAppMessages(id, Infinity, tl))).catch(() => [] as ImportMsg[])
  // Conversas que começaram no Volitt levam contexto de bastidor junto do texto do usuário: fica só o que ele digitou.
  const own = 'Mensagem do usuário para você:\n'
  for (const x of m) if (x.from === 'user' && x.text.includes(own)) x.text = x.text.slice(x.text.lastIndexOf(own) + own.length)
  return { msgs: m.slice(-300), format: formatOf(tl), skipped: tl.bad, origin: tl.origin }
}
