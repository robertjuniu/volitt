// Executa uma mensagem num agente e emite eventos normalizados.
import type { AgentEvent, RunRequest, RunResult } from '../shared/types'
import { t } from '../shared/i18n'
import { buildArgs, classifyError, createParser } from './adapters'
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { localDir, runShell, shq, spawnProc, uploadFiles, type Proc } from './exec'

type Emit = (ev: AgentEvent) => void

interface Active { stop(): void; answer(requestId: string, allow: boolean): void }
const active = new Map<string, Active>()

export function stopRun(runId: string) { active.get(runId)?.stop() }
export function answerPermission(runId: string, requestId: string, allow: boolean) { active.get(runId)?.answer(requestId, allow) }
export function stopAll() { for (const a of active.values()) a.stop(); for (const s of acpPool.values()) s.dispose() }

export async function runAgent(req: RunRequest, emit: Emit): Promise<RunResult> {
  let text = '', sessionId = req.sessionId, error: string | undefined, stopped = false
  const wrapped: Emit = (ev) => {
    if (ev.t === 'tool' && ev.images?.length) ev = { ...ev, images: ev.images.map(saveImage).filter(Boolean) as string[] }
    if (ev.t === 'text') text += ev.delta
    if (ev.t === 'session') sessionId = ev.sessionId
    // Depois de Parar, o CLI costuma responder com erro de interrupção: não é falha, a mensagem já mostra "Interrompido".
    if (ev.t === 'error' && stopped) return
    if (ev.t === 'error') error = ev.message
    emit(ev)
  }
  try {
    let prompt = req.prompt
    if (req.ensureDir) {
      // ~ fica fora das aspas para o shell expandir; o resto do caminho só tem caracteres seguros.
      if (req.connection.kind === 'ssh') await runShell(req.connection, '~', /^~\/[\w./-]+$/.test(req.cwd) ? `mkdir -p ~/${shq(req.cwd.slice(2))}` : `mkdir -p ${shq(req.cwd)}`, 20000)
      else mkdirSync(localDir(req.cwd), { recursive: true })
    }
    if (req.attachments?.length) {
      const paths = await uploadFiles(req.connection, req.cwd, req.attachments)
      prompt += `\n\nArquivos anexados:\n${paths.map((p) => `- ${p}`).join('\n')}`
    }
    const r = req.agent.kind === 'acp'
      ? await runAcp(req, prompt, wrapped, () => { stopped = true })
      : await runProcess(req, prompt, wrapped, () => { stopped = true })
    if (!r && !error && !stopped) error = t('O agente terminou sem responder.')
  } catch (e: any) {
    error = e?.message ?? String(e)
    wrapped({ t: 'error', message: error!, kind: e?.missing ? 'missing' : classifyError(error!) })
  } finally {
    active.delete(req.runId)
  }
  const ok = !error && !stopped
  emit({ t: 'done', ok, stopped })
  return { ok, stopped, sessionId, text, error }
}

/** Claude, Codex, Gemini e CLIs genéricos: um processo por mensagem. */
async function runProcess(req: RunRequest, prompt: string, emit: Emit, markStopped: () => void): Promise<boolean> {
  const kind = req.agent.kind
  const args = buildArgs(kind, req.agent.args, req)
  const proc: Proc = await spawnProc(req.connection, req.agent.command, args, req.cwd)
  const parse = createParser(kind)
  const rawPerms = new Map<string, any>()
  let gotResult = false, parsedError = false, stderr = '', wasStopped = false

  const send = (obj: unknown) => proc.write(JSON.stringify(obj) + '\n')
  proc.onLine((line) => {
    if (kind === 'claude') {
      let m: any
      try { m = JSON.parse(line) } catch { /* não é JSON: o parser registra como log */ }
      if (m?.type === 'control_request') {
        if (m.request?.subtype === 'can_use_tool') rawPerms.set(m.request_id, m.request)
        else send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Não suportado pelo Volitt' } })
      }
      // O Claude mantém o stdin aberto entre turnos; fechamos ao receber o resultado.
      if (m?.type === 'result') setTimeout(() => proc.end(), 0)
    }
    for (const ev of parse(line)) {
      emit(ev)
      if (ev.t === 'usage' && ev.run) gotResult = true
      if (ev.t === 'error') parsedError = true
    }
  })
  proc.onStderr((t) => { stderr += t; if (stderr.length > 8000) stderr = stderr.slice(-8000) })

  active.set(req.runId, {
    stop: () => {
      markStopped(); wasStopped = true
      if (kind === 'claude') send({ type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } })
      setTimeout(() => proc.kill(), kind === 'claude' ? 2500 : 0)
    },
    answer: (requestId, allow) => {
      const r = rawPerms.get(requestId)
      if (!r) return
      rawPerms.delete(requestId)
      send({ type: 'control_response', response: { subtype: 'success', request_id: requestId,
        response: allow ? { behavior: 'allow', updatedInput: r.input ?? {} } : { behavior: 'deny', message: 'The user denied this action in Volitt.' } } })
    }
  })

  // Imagens anexadas vão como imagem de verdade (o Claude vê), além do caminho no texto.
  const imgs = attachedImages(req)
  if (kind === 'claude') send({ type: 'user', message: { role: 'user', content: imgs.length ? [{ type: 'text', text: prompt }, ...imgs.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }))] : prompt } })
  else { proc.write(prompt); proc.end() }

  const code = await proc.done
  if (code === 97) throw new Error(stderr.trim() || t('Pasta não encontrada: {path}', { path: req.cwd }))
  if (code === 127) throw Object.assign(new Error(t('"{cmd}" não foi encontrado na conexão {conn}.', { cmd: req.agent.command, conn: req.connection.name })), { missing: true })
  // O erro que o CLI informou na saída vale mais que o stderr (que pode ter avisos de plugins, MCP etc.).
  // Parado pelo usuário: a saída com erro é efeito da interrupção, não um problema (a mensagem já mostra "Interrompido").
  if (!wasStopped && !gotResult && !parsedError && code !== 0 && code !== null) {
    const msg = stderr.trim().split('\n').slice(-6).join('\n') || t('O processo terminou com código {code}.', { code: code ?? '' })
    emit({ t: 'error', message: msg, kind: classifyError(msg) })
  } // Com sucesso, o stderr é só ruído da CLI (avisos de plugins, MCP, config): não mostramos.
  return gotResult || code === 0
}

// ---------- ACP (Agent Client Protocol) ----------

class AcpSession {
  proc!: Proc
  next = 1
  pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>()
  sessionId?: string
  loadSession = false
  emit: Emit = () => {}
  perms = new Map<string, { rpcId: number; options: any[] }>()
  muted = false
  dead = false
  idle?: NodeJS.Timeout
  models: any
  modes: any
  /** Modo "Sem restrições" do Volitt: aprova cada pedido de permissão do agente sem perguntar. */
  autoApprove = false

  constructor(public key: string) {}

  async start(req: RunRequest) {
    this.proc = await spawnProc(req.connection, req.agent.command, req.agent.args, req.cwd)
    this.proc.onLine((l) => this.onLine(l))
    let err = ''
    this.proc.onStderr((t) => { err = (err + t).slice(-4000) })
    this.proc.done.then((code) => {
      this.dead = true
      acpPool.delete(this.key)
      for (const p of this.pending.values()) p.rej(new Error(err.trim().split('\n').slice(-4).join('\n') || t('O agente encerrou (código {code}).', { code: code ?? '' })))
    })
    const init = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'Volitt', version: app.getVersion() }
    })
    this.loadSession = !!init?.agentCapabilities?.loadSession
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.next++
    this.proc.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return new Promise((res, rej) => this.pending.set(id, { res, rej }))
  }
  notify(method: string, params: unknown) { this.proc.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n') }
  reply(id: number, result?: unknown, error?: { code: number; message: string }) {
    this.proc.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n')
  }

  onLine(line: string) {
    let m: any
    try { m = JSON.parse(line) } catch { if (line.trim()) this.emit({ t: 'log', text: line }); return }
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(m.id)
      this.pending.delete(m.id)
      if (m.error) p?.rej(new Error(m.error.message ?? t('Erro do agente'))); else p?.res(m.result)
      return
    }
    if (m.method === 'session/update' && !this.muted) this.onUpdate(m.params?.update ?? {})
    else if (m.method === 'session/request_permission') {
      const tc = m.params?.toolCall ?? {}
      const reqId = `acp-${m.id}`
      this.perms.set(reqId, { rpcId: m.id, options: m.params?.options ?? [] })
      if (this.autoApprove) return this.answer(reqId, true)
      this.emit({ t: 'permission', requestId: reqId, title: tc.title ?? t('Ação do agente'), detail: tc.rawInput ? JSON.stringify(tc.rawInput, null, 2) : undefined })
    } else if (m.id !== undefined && m.method) this.reply(m.id, undefined, { code: -32601, message: 'Não suportado pelo Volitt' })
  }

  onUpdate(u: any) {
    const txt = (c: any) => (c?.type === 'text' ? c.text : '')
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': this.emit({ t: 'text', delta: txt(u.content) }); break
      case 'agent_thought_chunk': this.emit({ t: 'thinking', delta: txt(u.content) }); break
      case 'tool_call':
        this.emit({ t: 'tool', id: u.toolCallId, title: u.title ?? u.kind ?? 'Ferramenta', status: u.status === 'failed' ? 'error' : u.status === 'completed' ? 'done' : 'running',
          detail: u.rawInput ? JSON.stringify(u.rawInput, null, 2).slice(0, 2000) : undefined })
        break
      case 'tool_call_update': {
        const out = (u.content ?? []).map((c: any) => (c.type === 'diff' ? `--- ${c.path}\n${c.newText ?? ''}` : txt(c.content))).join('\n')
        const status = u.status === 'failed' ? 'error' : u.status === 'completed' ? 'done' : 'running'
        const images = (u.content ?? []).filter((c: any) => c.content?.type === 'image' && c.content.data).map((c: any) => `data:${c.content.mimeType ?? 'image/png'};base64,${c.content.data}`)
        this.emit({ t: 'tool', id: u.toolCallId, title: u.title ?? '', status, output: out ? out.slice(0, 4000) : undefined, images: images.length ? images : undefined })
        break
      }
      case 'available_commands_update':
        this.emit({ t: 'caps', commands: (u.availableCommands ?? []).map((x: any) => ({ name: x.name, description: x.description, hint: x.input?.hint })) })
        break
      case 'plan':
        this.emit({ t: 'tool', id: 'plan', title: 'Plano', status: 'done', output: (u.entries ?? []).map((e: any) => `${e.status === 'completed' ? '✓' : '·'} ${e.content}`).join('\n') })
        break
    }
  }

  answer(requestId: string, allow: boolean) {
    const p = this.perms.get(requestId)
    if (!p) return
    this.perms.delete(requestId)
    const opt = p.options.find((o: any) => o.kind === (allow ? 'allow_once' : 'reject_once')) ?? p.options.find((o: any) => String(o.kind).startsWith(allow ? 'allow' : 'reject'))
    this.reply(p.rpcId, { outcome: opt ? { outcome: 'selected', optionId: opt.optionId } : { outcome: 'cancelled' } })
  }

  cancel() {
    for (const id of [...this.perms.keys()]) { const p = this.perms.get(id)!; this.reply(p.rpcId, { outcome: { outcome: 'cancelled' } }); this.perms.delete(id) }
    if (this.sessionId) this.notify('session/cancel', { sessionId: this.sessionId })
  }

  dispose() { this.proc?.kill(); acpPool.delete(this.key) }
}

/** Modo próprio do Volitt para agentes ACP (não é um modo do agente). */
export const BYPASS = 'volitt-bypass'
const acpPool = new Map<string, AcpSession>()
const ACP_IDLE_MS = 15 * 60 * 1000

async function runAcp(req: RunRequest, prompt: string, emit: Emit, markStopped: () => void): Promise<boolean> {
  const key = `${req.paneKey}|${req.connection.id}|${req.agent.id}|${req.cwd}`
  let s = acpPool.get(key)
  if (s && s.dead) s = undefined
  if (!s) {
    s = new AcpSession(key)
    acpPool.set(key, s)
    s.emit = emit
    try { await s.start(req) } catch (e) { s.dispose(); throw e }
  }
  clearTimeout(s.idle)
  s.emit = emit
  const sess = s
  active.set(req.runId, { stop: () => { markStopped(); sess.cancel() }, answer: (id, allow) => sess.answer(id, allow) })

  if (!s.sessionId) {
    let res: any
    if (req.sessionId && s.loadSession) {
      s.muted = true // o agente reenvia o histórico; ele já está no app
      try { res = await s.request('session/load', { sessionId: req.sessionId, cwd: req.cwd, mcpServers: [] }); s.sessionId = req.sessionId } catch { /* cai para nova sessão */ }
      s.muted = false
    }
    if (!s.sessionId) {
      res = await s.request('session/new', { cwd: req.cwd, mcpServers: [] })
      s.sessionId = res.sessionId
      if (req.sessionId) emit({ t: 'log', text: t('Este agente não retoma sessões antigas: uma sessão nova foi aberta.') })
    }
    s.models = res?.models; s.modes = res?.modes
    emit({ t: 'session', sessionId: s.sessionId! })
    emit({ t: 'caps',
      models: s.models?.availableModels?.map((m: any) => ({ id: m.modelId, label: m.name ?? m.modelId, hint: m.description })),
      modes: s.modes?.availableModes?.map((m: any) => ({ id: m.id, label: m.name ?? m.id, hint: m.description })),
      currentModel: s.models?.currentModelId, currentMode: s.modes?.currentModeId })
  }
  if (req.model && s.models && s.models.currentModelId !== req.model) {
    try { await s.request('session/set_model', { sessionId: s.sessionId, modelId: req.model }); s.models.currentModelId = req.model }
    catch (e: any) { emit({ t: 'log', text: t('Não foi possível trocar o modelo: {error}', { error: e.message }) }) }
  }
  s.autoApprove = req.mode === BYPASS
  if (req.mode && req.mode !== BYPASS && s.modes && s.modes.currentModeId !== req.mode) {
    try { await s.request('session/set_mode', { sessionId: s.sessionId, modeId: req.mode }); s.modes.currentModeId = req.mode }
    catch (e: any) { emit({ t: 'log', text: t('Não foi possível trocar o modo: {error}', { error: e.message }) }) }
  }
  const r = await s.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: prompt }, ...attachedImages(req).map((i) => ({ type: 'image', mimeType: i.mime, data: i.data }))] })
  s.idle = setTimeout(() => sess.dispose(), ACP_IDLE_MS)
  if (r?.stopReason === 'refusal') emit({ t: 'error', message: t('O agente recusou a solicitação.'), kind: 'other' })
  return true
}

/** Imagem de ferramenta (data URL) → arquivo em <dados do app>/imagens; o histórico guarda só o caminho. */
function saveImage(dataUrl: string): string | null {
  const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i.exec(dataUrl)
  if (!m) return null
  try {
    const dir = join(app.getPath('userData'), 'imagens')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${m[1].toLowerCase().replace('jpeg', 'jpg')}`)
    writeFileSync(file, Buffer.from(m[2], 'base64'))
    return file
  } catch { return null }
}

/** Imagens anexadas (só arquivos locais, até 5 MB cada) em base64, para mandar como imagem ao agente. */
function attachedImages(req: RunRequest): { mime: string; data: string }[] {
  if (req.connection.kind !== 'local') return []
  const out: { mime: string; data: string }[] = []
  for (const f of req.attachments ?? []) {
    const m = /\.(png|jpe?g|gif|webp)$/i.exec(f)
    if (!m) continue
    try {
      const buf = readFileSync(f)
      if (buf.length <= 5 * 1024 * 1024) out.push({ mime: `image/${m[1].toLowerCase().replace('jpg', 'jpeg')}`, data: buf.toString('base64') })
    } catch { /* arquivo sumiu: segue só com o caminho */ }
  }
  return out
}
