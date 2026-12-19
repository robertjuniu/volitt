// Executa uma mensagem num agente e emite eventos normalizados.
import type { AgentEvent, RunRequest, RunResult } from '../shared/types'
import { t } from '../shared/i18n'
import { buildArgs, classifyError, cliError, createParser, stripAnsi } from './adapters'
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TEXT_MAX, tailBuffer } from './bounded'
import { localDir, runShell, shq, spawnProc, uploadFiles, type Proc } from './exec'

type Emit = (ev: AgentEvent) => void

/**
 * Prazos do executor (E4 · T16). controlMs: cada RPC de controle do ACP (initialize, sessão, modelo, modo).
 * graceMs: depois do cancelamento (Parar ou prazo da tarefa), quanto o agente tem para parar sozinho antes de o
 * processo ser encerrado. Os testes encurtam os dois.
 */
export const LIMITS = { controlMs: 60_000, graceMs: 5_000 }

// Abertura do processo: os testes trocam por um processo falso.
let spawnImpl: typeof spawnProc = spawnProc
export function setSpawnForTests(f?: typeof spawnProc) { spawnImpl = f ?? spawnProc }

/**
 * Parada de uma execução, por um motivo só: o Parar da pessoa ou o prazo da tarefa. Quem registra depois da parada
 * roda na hora (a parada pode chegar antes de o processo abrir).
 */
class RunCtl {
  why: 'user' | 'deadline' | null = null
  /** SSH: o fim remoto não foi confirmado. */
  uncertain = false
  answer: (requestId: string, allow: boolean) => void = () => {}
  cbs: (() => void)[] = []
  onStop(cb: () => void) { if (this.why) cb(); else this.cbs.push(cb) }
  stop(why: 'user' | 'deadline') {
    if (this.why) return
    this.why = why
    const cbs = this.cbs
    this.cbs = []
    for (const cb of cbs) cb()
  }
}

/**
 * Prazo da tarefa (E4 · T19) que para enquanto a execução espera a pessoa responder a um pedido de permissão: o prazo
 * existe para pegar agente travado, e esperar por quem está fora não é isso. Com o último pedido respondido, o tempo que
 * faltava volta a correr. Sem prazo (fora da Equipe), só mede a espera.
 */
export class TaskClock {
  /** Tempo parado à espera da pessoa, somado. */
  waitedMs = 0
  left: number
  onExpire: () => void
  timer: NodeJS.Timeout | undefined
  /** Início do trecho atual: correndo (nenhum pedido aberto) ou parado (algum aberto). */
  since = Date.now()
  open = new Set<string>()
  constructor(ms: number | undefined, onExpire: () => void) {
    this.left = ms ?? Infinity
    this.onExpire = onExpire
    if (ms) this.timer = setTimeout(onExpire, ms)
  }
  /** Pedido de permissão mostrado à pessoa: o primeiro aberto para o relógio. */
  wait(requestId: string) {
    if (this.open.has(requestId)) return
    if (!this.open.size) {
      clearTimeout(this.timer); this.timer = undefined
      const now = Date.now()
      this.left -= now - this.since
      this.since = now
    }
    this.open.add(requestId)
  }
  /** Pedido respondido: com o último fechado, o relógio volta a correr com o que faltava. */
  answered(requestId: string) {
    if (!this.open.delete(requestId) || this.open.size) return
    const now = Date.now()
    this.waitedMs += now - this.since
    this.since = now
    if (Number.isFinite(this.left)) this.timer = setTimeout(this.onExpire, Math.max(0, this.left))
  }
  /** Fim da execução: desliga o prazo e devolve a espera total (inclusive a de um pedido que ficou aberto). */
  end(): number {
    clearTimeout(this.timer); this.timer = undefined
    if (this.open.size) { this.waitedMs += Date.now() - this.since; this.open.clear() }
    return Math.round(this.waitedMs)
  }
}

interface Active { stop(): void; answer(requestId: string, allow: boolean): void }
const active = new Map<string, Active>()

export function stopRun(runId: string) { active.get(runId)?.stop() }
export function answerPermission(runId: string, requestId: string, allow: boolean) { active.get(runId)?.answer(requestId, allow) }
export function stopAll() { for (const a of active.values()) a.stop(); for (const s of [...acpPool.values()]) s.dispose() }

/** O fim remoto ficou sem confirmação: só no SSH, quando o processo não informou o código de saída. */
const unconfirmed = (req: RunRequest, proc?: Proc) => req.connection.kind === 'ssh' && !!proc?.exited && !proc.exited()

export async function runAgent(req: RunRequest, emit: Emit): Promise<RunResult> {
  let sessionId = req.sessionId, error: string | undefined, waitMs = 0
  // A resposta guardada é limitada (o fim, onde ficam os blocos que o app lê); a tela recebe cada pedaço.
  const text = tailBuffer(TEXT_MAX)
  const ctl = new RunCtl()
  // O prazo da tarefa (E4 · T19) vale para a execução inteira, menos a espera por uma resposta da pessoa.
  const clock = new TaskClock(req.deadlineMs, () => ctl.stop('deadline'))
  active.set(req.runId, { stop: () => ctl.stop('user'), answer: (id, allow) => { clock.answered(id); ctl.answer(id, allow) } })
  const wrapped: Emit = (ev) => {
    if (ev.t === 'permission' && !ctl.why) clock.wait(ev.requestId)
    if (ev.t === 'tool' && ev.images?.length) ev = { ...ev, images: ev.images.map(saveImage).filter(Boolean) as string[] }
    if (ev.t === 'text') text.push(ev.delta)
    if (ev.t === 'session') sessionId = ev.sessionId
    // Depois de Parar (ou do prazo), o CLI costuma responder com erro de interrupção: não é falha.
    if (ev.t === 'error' && ctl.why) return
    // Texto da CLI para a tela e para o registro: sem códigos de terminal; erros conhecidos com o que fazer.
    if (ev.t === 'error') { ev = cliError(req.agent.kind, ev); error = ev.message }
    if (ev.t === 'log') ev = { ...ev, text: stripAnsi(ev.text) }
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
    if (!ctl.why) {
      const r = req.agent.kind === 'acp' ? await runAcp(req, prompt, wrapped, ctl) : await runProcess(req, prompt, wrapped, ctl)
      if (!r && !error && !ctl.why) error = t('O agente terminou sem responder.')
    }
  } catch (e: any) {
    if (!ctl.why) {
      error = e?.message ?? String(e)
      wrapped({ t: 'error', message: error!, kind: e?.missing ? 'missing' : classifyError(error!) })
    }
  } finally {
    waitMs = clock.end()
    active.delete(req.runId)
  }
  if (ctl.why === 'deadline') {
    error = t('Prazo da tarefa esgotado: a execução foi interrompida.')
    emit({ t: 'error', message: error, kind: 'deadline' })
  }
  const stopped = ctl.why === 'user'
  const ok = !error && !ctl.why
  emit({ t: 'done', ok, stopped })
  return { ok, stopped, sessionId, text: (text.cut ? '…\n' : '') + text.kept(), error,
    ...(ctl.why === 'deadline' ? { endedBy: 'deadline' as const } : {}), ...(ctl.uncertain ? { uncertain: true } : {}), ...(waitMs > 0 ? { waitMs } : {}) }
}

/** Claude, Codex, Gemini e CLIs genéricos: um processo por mensagem. */
async function runProcess(req: RunRequest, prompt: string, emit: Emit, ctl: RunCtl): Promise<boolean> {
  const kind = req.agent.kind
  const args = buildArgs(kind, req.agent.args, req)
  const proc: Proc = await spawnImpl(req.connection, req.agent.command, args, req.cwd)
  const parse = createParser(kind)
  const rawPerms = new Map<string, any>()
  let gotResult = false, parsedError = false, stderr = ''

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

  // Parar ou prazo: o Claude recebe o pedido de interrupção e tem 2,5 s; os outros são encerrados na hora.
  let killTimer: NodeJS.Timeout | undefined
  ctl.onStop(() => {
    if (kind === 'claude') send({ type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } })
    killTimer = setTimeout(() => proc.kill(), kind === 'claude' ? 2500 : 0)
  })
  ctl.answer = (requestId, allow) => {
    const r = rawPerms.get(requestId)
    if (!r) return
    rawPerms.delete(requestId)
    send({ type: 'control_response', response: { subtype: 'success', request_id: requestId,
      response: allow ? { behavior: 'allow', updatedInput: r.input ?? {} } : { behavior: 'deny', message: 'The user denied this action in Volitt.' } } })
  }

  // Imagens anexadas vão como imagem de verdade (o Claude vê), além do caminho no texto.
  const imgs = attachedImages(req)
  if (kind === 'claude') send({ type: 'user', message: { role: 'user', content: imgs.length ? [{ type: 'text', text: prompt }, ...imgs.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }))] : prompt } })
  else { proc.write(prompt); proc.end() }

  const code = await proc.done
  clearTimeout(killTimer)
  // Sem resultado e sem o código de saída remoto: não se sabe se a CLI terminou o trabalho no servidor.
  if (!gotResult && unconfirmed(req, proc)) ctl.uncertain = true
  if (code === 97) throw new Error(stderr.trim() || t('Pasta não encontrada: {path}', { path: req.cwd }))
  if (code === 127) throw Object.assign(new Error(t('"{cmd}" não foi encontrado na conexão {conn}.', { cmd: req.agent.command, conn: req.connection.name })), { missing: true })
  // O erro que o CLI informou na saída vale mais que o stderr (que pode ter avisos de plugins, MCP etc.).
  // Parado pelo usuário: a saída com erro é efeito da interrupção, não um problema (a mensagem já mostra "Interrompido").
  if (!ctl.why && !gotResult && !parsedError && code !== 0 && code !== null) {
    const msg = stderr.trim().split('\n').slice(-6).join('\n') || t('O processo terminou com código {code}.', { code: code ?? '' })
    emit({ t: 'error', message: msg, kind: classifyError(msg) })
  } // Com sucesso, o stderr é só ruído da CLI (avisos de plugins, MCP, config): não mostramos.
  return gotResult || code === 0
}

// ---------- ACP (Agent Client Protocol) ----------

type Pending = { res: (v: any) => void; rej: (e: Error) => void }

class AcpSession {
  key: string
  proc!: Proc
  next = 1
  /** Pedidos à espera de resposta: cada um termina uma vez (resposta, erro, prazo ou fim do processo). */
  pending = new Map<number, Pending>()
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

  constructor(key: string) { this.key = key }

  async start(req: RunRequest) {
    this.proc = await spawnImpl(req.connection, req.agent.command, req.agent.args, req.cwd)
    this.proc.onLine((l) => this.onLine(l))
    let err = ''
    this.proc.onStderr((t) => { err = (err + t).slice(-4000) })
    this.proc.done.then((code) => {
      this.dead = true
      clearTimeout(this.idle)
      if (acpPool.get(this.key) === this) acpPool.delete(this.key)
      const e = new Error(err.trim().split('\n').slice(-4).join('\n') || t('O agente encerrou (código {code}).', { code: code ?? '' }))
      for (const p of [...this.pending.values()]) p.rej(e)
    })
    const init = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'Volitt', version: app.getVersion() }
    }, LIMITS.controlMs)
    this.loadSession = !!init?.agentCapabilities?.loadSession
  }

  /** Pedido JSON-RPC. Com `timeoutMs`, sem resposta a tempo ele termina com erro (e o chamador encerra a sessão). */
  request(method: string, params: unknown, timeoutMs?: number): Promise<any> {
    if (this.dead) return Promise.reject(new Error(t('O agente encerrou (código {code}).', { code: '' })))
    const id = this.next++
    return new Promise((res, rej) => {
      let timer: NodeJS.Timeout | undefined
      const settle = (fn: () => void) => { if (!this.pending.delete(id)) return; clearTimeout(timer); fn() }
      this.pending.set(id, { res: (v) => settle(() => res(v)), rej: (e) => settle(() => rej(e)) })
      if (timeoutMs) timer = setTimeout(() => settle(() => rej(Object.assign(new Error(t('O agente não respondeu a tempo ({method}).', { method })), { timeout: true }))), timeoutMs)
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }
  write(obj: unknown) { if (!this.dead) this.proc.write(JSON.stringify(obj) + '\n') }
  notify(method: string, params: unknown) { this.write({ jsonrpc: '2.0', method, params }) }
  reply(id: number, result?: unknown, error?: { code: number; message: string }) {
    this.write(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result })
  }

  onLine(line: string) {
    let m: any
    try { m = JSON.parse(line) } catch { if (line.trim()) this.emit({ t: 'log', text: line }); return }
    if (m.id !== undefined && !m.method) {
      // Resposta repetida ou atrasada (depois do prazo) não encontra o pedido: não faz nada.
      const p = this.pending.get(m.id)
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

  /** Encerra a sessão: o processo morre e cada pedido pendente termina com erro, uma vez. Nenhum timer fica. */
  dispose() {
    this.dead = true
    this.proc?.kill()
    clearTimeout(this.idle)
    if (acpPool.get(this.key) === this) acpPool.delete(this.key)
    const e = new Error(t('Sessão do agente encerrada.'))
    for (const p of [...this.pending.values()]) p.rej(e)
  }
}

/** Modo próprio do Volitt para agentes ACP (não é um modo do agente). */
export const BYPASS = 'volitt-bypass'
const acpPool = new Map<string, AcpSession>()
const ACP_IDLE_MS = 15 * 60 * 1000

async function runAcp(req: RunRequest, prompt: string, emit: Emit, ctl: RunCtl): Promise<boolean> {
  const key = `${req.paneKey}|${req.connection.id}|${req.agent.id}|${req.cwd}`
  let s = acpPool.get(key)
  if (s && s.dead) s = undefined
  const fresh = !s
  if (!s) { s = new AcpSession(key); acpPool.set(key, s) }
  const sess = s
  clearTimeout(sess.idle)
  sess.emit = emit
  ctl.answer = (id, allow) => sess.answer(id, allow)
  // Parar ou prazo: pede o cancelamento (permissões pendentes voltam como canceladas). Se o agente não parar dentro
  // da folga, a sessão é encerrada. A folga acaba junto com o pedido.
  let grace: NodeJS.Timeout | undefined
  ctl.onStop(() => { sess.cancel(); grace = setTimeout(() => sess.dispose(), LIMITS.graceMs) })
  /** RPC de controle: sem resposta a tempo (ou com o agente morto), a execução para; outro erro só vira aviso. */
  const control = async (method: string, params: unknown, warn: (msg: string) => string) => {
    try { await sess.request(method, params, LIMITS.controlMs); return true }
    catch (e: any) { if (e?.timeout || sess.dead) throw e; emit({ t: 'log', text: warn(e.message) }); return false }
  }
  try {
    if (fresh) await sess.start(req)
    if (!sess.sessionId) {
      let res: any
      if (req.sessionId && sess.loadSession) {
        sess.muted = true // o agente reenvia o histórico; ele já está no app
        try { res = await sess.request('session/load', { sessionId: req.sessionId, cwd: req.cwd, mcpServers: [] }, LIMITS.controlMs); sess.sessionId = req.sessionId }
        catch (e: any) { if (e?.timeout || sess.dead) throw e /* senão, cai para nova sessão */ }
        finally { sess.muted = false }
      }
      if (!sess.sessionId) {
        res = await sess.request('session/new', { cwd: req.cwd, mcpServers: [] }, LIMITS.controlMs)
        sess.sessionId = res.sessionId
        if (req.sessionId) emit({ t: 'log', text: t('Este agente não retoma sessões antigas: uma sessão nova foi aberta.') })
      }
      sess.models = res?.models; sess.modes = res?.modes
      emit({ t: 'session', sessionId: sess.sessionId! })
      emit({ t: 'caps',
        models: sess.models?.availableModels?.map((m: any) => ({ id: m.modelId, label: m.name ?? m.modelId, hint: m.description })),
        modes: sess.modes?.availableModes?.map((m: any) => ({ id: m.id, label: m.name ?? m.id, hint: m.description })),
        currentModel: sess.models?.currentModelId, currentMode: sess.modes?.currentModeId })
    }
    if (req.model && sess.models && sess.models.currentModelId !== req.model) {
      if (await control('session/set_model', { sessionId: sess.sessionId, modelId: req.model }, (error) => t('Não foi possível trocar o modelo: {error}', { error }))) sess.models.currentModelId = req.model
    }
    sess.autoApprove = req.mode === BYPASS
    if (req.mode && req.mode !== BYPASS && sess.modes && sess.modes.currentModeId !== req.mode) {
      if (await control('session/set_mode', { sessionId: sess.sessionId, modeId: req.mode }, (error) => t('Não foi possível trocar o modo: {error}', { error }))) sess.modes.currentModeId = req.mode
    }
    // O pedido da mensagem não tem prazo próprio: termina pela resposta, pelo Parar ou pelo prazo da tarefa.
    const r = await sess.request('session/prompt', { sessionId: sess.sessionId, prompt: [{ type: 'text', text: prompt }, ...attachedImages(req).map((i) => ({ type: 'image', mimeType: i.mime, data: i.data }))] })
    if (r?.stopReason === 'refusal') emit({ t: 'error', message: t('O agente recusou a solicitação.'), kind: 'other' })
    return true
  } catch (e) {
    // Sem resposta a tempo (ou falha ao abrir): a sessão fica num estado desconhecido; o próximo envio abre outra.
    sess.dispose()
    if (unconfirmed(req, sess.proc)) ctl.uncertain = true
    throw e
  } finally {
    clearTimeout(grace)
    if (!sess.dead) sess.idle = setTimeout(() => sess.dispose(), ACP_IDLE_MS)
  }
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
