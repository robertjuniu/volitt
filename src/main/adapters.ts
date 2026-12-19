// Adaptadores: como chamar cada CLI e como traduzir a saída dele em eventos do app.
// Funções puras (sem processo), testadas em tests/adapters.test.ts.
import type { AdapterKind, AgentEvent, Capabilities, Option, UsageWindow } from '../shared/types'
import { locale, t } from '../shared/i18n.ts'

const DEFAULT = { id: '', label: 'Padrão do provedor' }
// shortcut: versão dos aliases do Claude fixa aqui; atualizar quando sair modelo novo.
const CLAUDE_ALIAS: Record<string, string> = { fable: 'Fable 5.2', opus: 'Opus 5.5', sonnet: 'Sonnet 5.5', haiku: 'Haiku 5.5' }
export const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export const EFFORT_LABEL: Record<string, string> = { minimal: 'Mínimo', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Extra alto', max: 'Máximo', ultra: 'Ultra' }
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** Códigos de terminal (cor, cursor, título) que algumas CLIs escrevem mesmo sem terminal. */
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[0-~]?/g
export const stripAnsi = (s: string) => s.replace(ANSI, '')

type ErrorEvent = Extract<AgentEvent, { t: 'error' }>
/**
 * Erro de uma CLI pronto para a tela e para o registro da tarefa: sem códigos de terminal, sem a mesma linha repetida
 * e, nos casos conhecidos, com o que a pessoa pode fazer. Gemini numa pasta em que ele não confia: o Volitt explica
 * como confiar e não pula a verificação (passar --skip-trust seria decidir pela pessoa).
 */
export function cliError(kind: AdapterKind, ev: ErrorEvent): ErrorEvent {
  const seen = new Set<string>()
  const lines = stripAnsi(ev.message).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim() && !seen.has(l) && seen.add(l))
  const message = lines.join('\n') || t('A CLI informou um erro sem descrição.')
  const untrusted = kind === 'gemini' ? lines.find((l) => /not running in a trusted (directory|folder)/i.test(l)) : undefined
  if (untrusted) {
    return { t: 'error', kind: 'trust', message: t('O Gemini CLI não confia nesta pasta e, sem essa confirmação, não roda pelo Volitt. Abra o Gemini uma vez nesta pasta (comando gemini, no terminal), confirme que confia nela e envie de novo. O Volitt não pula essa verificação por você.')
      + '\n\n' + t('Mensagem do Gemini: {msg}', { msg: untrusted.trim() }) }
  }
  return { ...ev, message }
}

/** Nome legível com versão: claude-opus-5-5 → Opus 5.5, gpt-6.2-sol → GPT-6.2 Sol, opus → Opus 5.5. */
export function modelLabel(id: string): string {
  if (!id) return 'Modelo padrão'
  if (CLAUDE_ALIAS[id]) return CLAUDE_ALIAS[id]
  let m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id)
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? '.' + m[3] : ''}`
  m = /^gpt-([\d.]+)(?:-(.+))?$/.exec(id)
  if (m) return `GPT-${m[1]}${m[2] ? ' ' + m[2].split('-').map(cap).join(' ') : ''}`
  m = /^gemini-(.+)$/.exec(id)
  if (m) return 'Gemini ' + m[1].split('-').map(cap).join(' ')
  return id
}

/** Saída de `agy models` ("slug<TAB>Nome (Esforço)"): junta as variantes de esforço num modelo só. */
export function parseVariantModels(out: string): { models: Option[]; efforts: Record<string, string[]> } {
  const models: Option[] = [], efforts: Record<string, string[]> = {}
  for (const line of out.split(/\r?\n/)) {
    const [slug, name] = line.split('\t').map((x) => x?.trim())
    if (!slug || !name) continue
    const m = /^(.*) \(([^)]+)\)$/.exec(name)
    const eff = m?.[2].toLowerCase()
    const variant = !!eff && EFFORT_ORDER.includes(eff) && slug.endsWith('-' + eff)
    const base = variant ? slug.slice(0, -eff!.length - 1) : slug
    if (!models.some((o) => o.id === base)) models.push({ id: base, label: variant ? m![1] : name })
    if (variant) (efforts[base] ??= []).push(eff!)
  }
  for (const k in efforts) efforts[k].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
  return { models, efforts }
}

export function capabilitiesFor(kind: AdapterKind): Capabilities {
  switch (kind) {
    case 'claude':
      return {
        models: [DEFAULT,
          ...Object.entries(CLAUDE_ALIAS).map(([id, label]) => ({ id, label }))],
        efforts: [DEFAULT,
          { id: 'low', label: 'Baixo' }, { id: 'medium', label: 'Médio' }, { id: 'high', label: 'Alto' },
          { id: 'xhigh', label: 'Extra alto' }, { id: 'max', label: 'Máximo' }],
        modes: [{ id: '', label: 'Padrão', hint: 'pede aprovação para ações sensíveis' },
          { id: 'acceptEdits', label: 'Aceitar edições', hint: 'edita arquivos sem perguntar' },
          { id: 'auto', label: 'Automático', hint: 'o próprio Claude decide o que é seguro' },
          { id: 'plan', label: 'Planejar', hint: 'somente leitura, propõe um plano' },
          { id: 'bypassPermissions', label: 'Sem restrições', hint: 'nunca pede aprovação' }],
        resume: true, quota: true, permissions: true
      }
    case 'codex':
      return {
        models: [DEFAULT],
        efforts: [DEFAULT, { id: 'low', label: 'Baixo' }, { id: 'medium', label: 'Médio' },
          { id: 'high', label: 'Alto' }, { id: 'xhigh', label: 'Extra alto' }, { id: 'max', label: 'Máximo' }],
        modes: [{ id: '', label: 'Padrão' },
          { id: 'read-only', label: 'Somente leitura' },
          { id: 'workspace-write', label: 'Editar na pasta' },
          { id: 'danger-full-access', label: 'Acesso total' }],
        resume: true, quota: false, permissions: false
      }
    case 'gemini':
      return {
        models: [DEFAULT, { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }, { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }],
        efforts: [DEFAULT],
        effortUnavailable: 'Indisponível no Gemini CLI',
        modes: [{ id: '', label: 'Padrão', hint: 'ações que pedem aprovação são negadas' },
          { id: 'auto_edit', label: 'Aceitar edições' }, { id: 'yolo', label: 'Sem restrições' }],
        resume: true, quota: false, permissions: false
      }
    case 'acp':
      return {
        models: [DEFAULT], efforts: [DEFAULT], modes: [{ id: '', label: 'Padrão' }],
        effortUnavailable: 'Indisponível via ACP',
        resume: true, quota: false, permissions: true
      }
    default:
      return {
        models: [DEFAULT], efforts: [DEFAULT], modes: [{ id: '', label: 'Padrão' }],
        effortUnavailable: 'Indisponível',
        
        resume: false, quota: false, permissions: false
      }
  }
}

const SAFE = /^[\w.:@/\-[\]=" ]+$/
/** Valores vêm da interface; só aceitamos tokens simples para nunca injetar opções/comandos. */
export function safeToken(v: string | undefined): string | undefined {
  if (!v) return undefined
  if (!SAFE.test(v) || v.startsWith('-')) throw new Error(`Valor inválido: ${v}`)
  return v
}

export interface BuildOpts { model?: string; effort?: string; mode?: string; sessionId?: string }

/** Argumentos do CLI. O texto da mensagem sempre vai por stdin, nunca na linha de comando. */
export function buildArgs(kind: AdapterKind, base: string[], o: BuildOpts): string[] {
  const model = safeToken(o.model), effort = safeToken(o.effort), mode = safeToken(o.mode), sid = safeToken(o.sessionId)
  const a = [...base]
  if (kind === 'claude') {
    a.push('-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio')
    if (model) a.push('--model', model)
    if (effort) a.push('--effort', effort)
    if (mode) a.push('--permission-mode', mode)
    if (sid) a.push('--resume', sid)
  } else if (kind === 'codex') {
    a.push('exec')
    if (sid) a.push('resume', sid)
    a.push('--json', '--skip-git-repo-check')
    if (model) a.push('-m', model)
    if (effort) a.push('-c', `model_reasoning_effort="${effort}"`)
    if (mode) a.push('-c', `sandbox_mode="${mode}"`)
    a.push('-')
  } else if (kind === 'gemini') {
    a.push('--output-format', 'stream-json')
    if (model) a.push('-m', model)
    if (mode) a.push('--approval-mode', mode)
    if (sid) a.push('--resume', sid)
  }
  return a
}

export function classifyError(msg: string): 'auth' | 'quota' | 'other' {
  const m = msg.toLowerCase()
  if (/(not logged in|please run \/login|login|unauthori[sz]ed|\b401\b|authenticat|expired token|credentials)/.test(m)) return 'auth'
  if (/(rate limit|usage limit|quota|\b429\b|limit reached|resource_exhausted|out of credits|payment required)/.test(m)) return 'quota'
  return 'other'
}

const clip = (s: string, n = 4000) => (s.length > n ? s.slice(0, n) + `\n… (+${s.length - n} caracteres)` : s)

function toolTitle(name: string, input: any): { title: string; detail?: string } {
  if (!input || typeof input !== 'object') return { title: name }
  const first = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description
  return { title: first ? `${name} · ${String(first).split('\n')[0].slice(0, 120)}` : name, detail: clip(JSON.stringify(input, null, 2), 2000) }
}

function stringifyContent(c: any): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('')
  return c == null ? '' : JSON.stringify(c)
}

const WINDOW_LABELS: Record<string, string> = {
  five_hour: 'Sessão · 5 h', seven_day: 'Semana',
  seven_day_opus: 'Semana · Opus', seven_day_sonnet: 'Semana · Sonnet'
}

/** Cria um parser com estado para as linhas de saída de um CLI. */
export function createParser(kind: AdapterKind): (line: string) => AgentEvent[] {
  if (kind === 'claude') return claudeParser()
  if (kind === 'codex') return codexParser()
  if (kind === 'gemini') return geminiParser()
  return (line) => [{ t: 'text', delta: line + '\n' }]
}

function claudeParser() {
  let textBlocks = 0
  let lastCtx: number | undefined // contexto da última chamada ao modelo (o "result" soma todas as do turno)
  return (line: string): AgentEvent[] => {
    let e: any
    try { e = JSON.parse(line) } catch { return line.trim() ? [{ t: 'log', text: line }] : [] }
    switch (e.type) {
      case 'system':
        if (e.subtype === 'init') {
          return [{ t: 'session', sessionId: e.session_id, model: e.model, plan: e.apiKeySource === 'none' ? 'subscription' : 'api' }]
        }
        return []
      case 'stream_event': {
        const ev = e.event
        if (e.parent_tool_use_id) return [] // saída de subagentes fica dentro da ferramenta
        if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text') {
          return textBlocks++ > 0 ? [{ t: 'text', delta: '\n\n' }] : []
        }
        if (ev?.type === 'content_block_delta') {
          if (ev.delta?.type === 'text_delta') return [{ t: 'text', delta: ev.delta.text }]
          if (ev.delta?.type === 'thinking_delta') return [{ t: 'thinking', delta: ev.delta.thinking }]
        }
        return []
      }
      case 'assistant': {
        if (e.parent_tool_use_id) return []
        const mu = e.message?.usage
        if (mu) lastCtx = (mu.input_tokens ?? 0) + (mu.cache_read_input_tokens ?? 0) + (mu.cache_creation_input_tokens ?? 0) + (mu.output_tokens ?? 0)
        const out: AgentEvent[] = []
        for (const b of e.message?.content ?? []) {
          if (b.type === 'tool_use') out.push({ t: 'tool', id: b.id, status: 'running', ...toolTitle(b.name, b.input) })
        }
        if (e.error) out.push({ t: 'error', message: stringifyContent(e.message?.content) || e.error, kind: classifyError(String(e.error)) as any })
        return out
      }
      case 'user': {
        const out: AgentEvent[] = []
        const content = e.message?.content
        if (Array.isArray(content)) for (const b of content) {
          if (b.type === 'tool_result') {
            // Imagens devolvidas pela ferramenta (print de navegador, leitura de PNG…) vão à parte, para o app mostrar.
            const images = Array.isArray(b.content) ? b.content.filter((x: any) => x?.type === 'image' && x.source?.data).map((x: any) => `data:${x.source.media_type ?? 'image/png'};base64,${x.source.data}`) : []
            out.push({ t: 'tool', id: b.tool_use_id, title: '', status: b.is_error ? 'error' : 'done', output: clip(stringifyContent(b.content)), images: images.length ? images : undefined })
          }
        }
        return out
      }
      case 'rate_limit_event': {
        const info = e.rate_limit_info ?? {}
        const wins: UsageWindow[] = Object.entries(info.unifiedWindows ?? {}).map(([id, w]: [string, any]) => ({
          id, label: WINDOW_LABELS[id] ?? id, utilization: typeof w.utilization === 'number' ? w.utilization : null,
          resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined, status: w.status
        }))
        const out: AgentEvent[] = [{ t: 'usage', windows: wins }]
        if (info.status === 'rejected') {
          const when = info.resetsAt ? new Date(info.resetsAt * 1000).toLocaleString(locale()) : t('em breve')
          out.push({ t: 'error', kind: 'quota', message: t('Cota da assinatura esgotada. Renova {when}.', { when }) })
        }
        return out
      }
      case 'control_request':
        if (e.request?.subtype === 'can_use_tool') {
          const { title, detail } = toolTitle(e.request.tool_name, e.request.input)
          return [{ t: 'permission', requestId: e.request_id, title, detail }]
        }
        return []
      case 'result': {
        const u = e.usage ?? {}
        const out: AgentEvent[] = [{ t: 'usage', run: {
          input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens,
          cacheWrite: u.cache_creation_input_tokens, costUSD: e.total_cost_usd, durationMs: e.duration_ms,
          context: lastCtx, contextWindow: Math.max(0, ...Object.values(e.modelUsage ?? {}).map((m: any) => m?.contextWindow ?? 0)) || undefined } }]
        if (e.is_error || (e.subtype && e.subtype !== 'success')) {
          const msg = String(e.result ?? e.errors?.join?.('\n') ?? e.subtype)
          out.push({ t: 'error', message: msg, kind: classifyError(msg) })
        }
        return out
      }
      default:
        return []
    }
  }
}

function codexParser() {
  let texts = 0
  return (line: string): AgentEvent[] => {
    let e: any
    try { e = JSON.parse(line) } catch { return line.trim() ? [{ t: 'log', text: line }] : [] }
    switch (e.type) {
      case 'thread.started': return [{ t: 'session', sessionId: e.thread_id }]
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const it = e.item ?? {}
        const done = e.type === 'item.completed'
        if (it.type === 'agent_message' && done) return [{ t: 'text', delta: (texts++ ? '\n\n' : '') + (it.text ?? '') }]
        if (it.type === 'reasoning' && done) return [{ t: 'thinking', delta: (it.text ?? '') + '\n' }]
        if (it.type === 'command_execution') {
          const status = !done ? 'running' : it.exit_code === 0 || it.status === 'completed' ? 'done' : 'error'
          return [{ t: 'tool', id: it.id, title: `Comando · ${it.command ?? ''}`, status, output: done ? clip(it.aggregated_output ?? '') : undefined }]
        }
        if (it.type === 'file_change') {
          const files = (it.changes ?? []).map((c: any) => `${c.kind ?? ''} ${c.path}`).join('\n')
          return [{ t: 'tool', id: it.id, title: `Arquivos alterados (${(it.changes ?? []).length})`, status: done ? 'done' : 'running', output: files }]
        }
        if (it.type === 'mcp_tool_call' || it.type === 'web_search') {
          return [{ t: 'tool', id: it.id, title: it.type === 'web_search' ? `Busca · ${it.query ?? ''}` : `${it.server ?? ''} · ${it.tool ?? ''}`, status: done ? 'done' : 'running' }]
        }
        if (it.type === 'error') return [] // avisos do Codex (config, plugins); erro de verdade vem em turn.failed
        return []
      }
      case 'turn.completed': {
        const u = e.usage ?? {}
        return [{ t: 'usage', run: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cached_input_tokens } }]
      }
      case 'turn.failed':
      case 'error': {
        let msg = String(e.error?.message ?? e.message ?? t('Erro desconhecido'))
        try { const j = JSON.parse(msg); msg = j.error?.message ?? msg } catch { /* texto simples */ }
        return e.type === 'error' ? [] : [{ t: 'error', message: msg, kind: classifyError(msg) }]
      }
      default: return []
    }
  }
}

function geminiParser() {
  let texts = 0, lastRole = ''
  return (line: string): AgentEvent[] => {
    let e: any
    try { e = JSON.parse(line) } catch { return line.trim() ? [{ t: 'log', text: line }] : [] }
    switch (e.type) {
      case 'init': return [{ t: 'session', sessionId: e.session_id, model: e.model }]
      case 'message':
        if (e.role !== 'assistant') { lastRole = e.role; return [] }
        { const sep = lastRole !== 'assistant' && texts++ > 0 ? '\n\n' : ''; lastRole = 'assistant'
          return [{ t: 'text', delta: sep + (e.content ?? '') }] }
      case 'tool_use': lastRole = 'tool'; return [{ t: 'tool', id: e.tool_id, status: 'running', ...toolTitle(e.tool_name, e.parameters) }]
      case 'tool_result':
        return [{ t: 'tool', id: e.tool_id, title: '', status: e.status === 'success' ? 'done' : 'error', output: clip(String(e.output ?? e.error?.message ?? '')) }]
      case 'error': {
        const msg = String(e.message ?? 'Erro')
        return [e.severity === 'warning' ? { t: 'log', text: msg } : { t: 'error', message: msg, kind: classifyError(msg) }]
      }
      case 'result': {
        const s = e.stats ?? {}
        const out: AgentEvent[] = [{ t: 'usage', run: { input: s.input_tokens, output: s.output_tokens, cacheRead: s.cached, durationMs: s.duration_ms } }]
        if (e.status && e.status !== 'success') {
          const msg = String(e.error?.message ?? t('Falha na execução'))
          out.push({ t: 'error', message: msg, kind: classifyError(msg) })
        }
        return out
      }
      default: return []
    }
  }
}

/** Saída de `agy usage --json` → janelas de cota (Gemini e Claude/GPT, 5 h e semana). Data de reset 1970 = sem uso ainda. */
export function parseAgyUsage(out: string): UsageWindow[] {
  let groups: any[] = []
  try { groups = JSON.parse(out)?.command?.data?.groups ?? [] } catch { return [] }
  const short = (n: string) => (/gemini/i.test(n) ? 'Gemini' : /claude|gpt/i.test(n) ? 'Claude e GPT' : n)
  return groups.flatMap((g) => (g.buckets ?? []).map((b: any) => {
    const reset = Date.parse(b.reset_time)
    return {
      id: b.id, label: `${short(g.name)} · ${b.window === '5h' ? '5 h' : b.window === 'weekly' ? 'semana' : b.window}`,
      utilization: typeof b.remaining_fraction === 'number' ? Math.max(0, Math.min(1, 1 - b.remaining_fraction)) : null,
      resetsAt: reset > 86400000 ? reset : undefined
    }
  }))
}
