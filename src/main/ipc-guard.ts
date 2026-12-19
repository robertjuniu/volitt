// Fronteira do IPC (E3 · T11). Funções puras, sem Electron: antes de qualquer efeito, o processo principal confere
// quem mandou (a janela principal, o frame principal, a página do próprio app) e a forma do que veio.
// Cada canal registrado precisa de uma regra aqui; canal sem regra não é registrado.
import { parseManifest } from '../shared/manifest'
import type { AdapterKind, AgentDef, Connection, RunRequest } from '../shared/types'
import { isAppUrl, type AppOrigin } from '../shared/url-policy'
import { SUGGEST_HELPERS } from '../shared/suggest'
import { isCheckTaskRef } from './check-runs'

/** Quem mandou a mensagem, já lido do evento do Electron. */
export interface SenderInfo {
  /** O webContents é o da janela principal (não a prévia nem outra janela). */
  mainWindow: boolean
  /** Veio do frame principal (não de um iframe). */
  mainFrame: boolean
  /** Endereço do frame no momento da mensagem (null se ele já foi descartado). */
  url: string | null
}

export const trustedSender = (s: SenderInfo, o: AppOrigin): boolean => s.mainWindow && s.mainFrame && !!s.url && isAppUrl(s.url, o)

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const str = (x: unknown, max = 4096): x is string => typeof x === 'string' && x.length <= max
const optStr = (x: unknown, max = 4096) => x === undefined || x === null || str(x, max)
const bool = (x: unknown): x is boolean => typeof x === 'boolean'
const id = (x: unknown) => str(x, 300) && !!x.trim()
const strList = (x: unknown, n = 200, max = 4096) => Array.isArray(x) && x.length <= n && x.every((s) => str(s, max))
const KINDS: AdapterKind[] = ['claude', 'codex', 'gemini', 'acp', 'plain']
const DAY_MS = 24 * 3600 * 1000
/** Auxiliares que a conversa permite (E4 · T18): nomes conhecidos, sem repetição. */
const SUGGEST_TO: readonly string[] = SUGGEST_HELPERS
const helperList = (x: unknown) => x === undefined || (Array.isArray(x) && x.length <= 4 && new Set(x).size === x.length && x.every((h) => ['claude', 'codex', 'agy', 'gemini'].includes(h as string)))

/** Conexão: local, ou SSH com endereço e campos do tipo certo (dados antigos sem nome continuam valendo). */
export function isConnection(c: unknown): c is Connection {
  if (!isObj(c) || !id(c.id) || !optStr(c.name, 500)) return false
  if (c.kind === 'local') return true
  if (c.kind !== 'ssh' || !str(c.host, 1024) || !c.host.trim()) return false
  const portOk = c.port === undefined || c.port === null || (Number.isInteger(c.port) && (c.port as number) > 0 && (c.port as number) < 65536)
  const authOk = c.auth === undefined || c.auth === 'key' || c.auth === 'password' || c.auth === 'agent'
  return portOk && authOk && optStr(c.user, 256) && optStr(c.keyPath) && optStr(c.passwordEnc, 16384) && optStr(c.hostFingerprint, 200)
}

/** Agente: tipo conhecido, executável e argumentos em texto. */
export function isAgentDef(a: unknown): a is AgentDef {
  return isObj(a) && id(a.id) && KINDS.includes(a.kind as AdapterKind) && str(a.command) && !!a.command.trim()
    && (a.args === undefined || strList(a.args, 64)) && optStr(a.name, 500)
}

export function isRunRequest(r: unknown): r is RunRequest {
  return isObj(r) && id(r.runId) && id(r.paneKey) && isConnection(r.connection) && isAgentDef(r.agent) && str(r.cwd)
    && str(r.prompt, 4_000_000) && optStr(r.model, 300) && optStr(r.effort, 100) && optStr(r.mode, 100) && optStr(r.sessionId, 300)
    && (r.attachments === undefined || strList(r.attachments, 100)) && (r.ensureDir === undefined || bool(r.ensureDir))
    && (r.deadlineMs === undefined || (Number.isInteger(r.deadlineMs) && (r.deadlineMs as number) > 0 && (r.deadlineMs as number) <= DAY_MS))
    && (r.msgId === undefined || id(r.msgId)) && (r.task === undefined || isRunTask(r.task))
}
const ROLES = ['plan', 'writer', 'review']
const isRunTask = (x: unknown) => isObj(x) && id(x.id) && ROLES.includes(x.role as string) && Number.isInteger(x.revision) && (x.revision as number) >= 0 && (x.revision as number) <= 1000
/** Projeção de uma tarefa (E5 · T23): objeto com id e sequência, de tamanho limitado. */
const isTaskCopy = (x: unknown) => {
  if (!isObj(x) || !id(x.id) || !Number.isInteger(x.seq) || (x.seq as number) < 1) return false
  try { return JSON.stringify(x).length <= 2_000_000 } catch { return false }
}
const seqArg = (n: unknown) => Number.isInteger(n) && (n as number) >= 0

/** Estado salvo: o objeto inteiro do app, nunca um pedaço (gravar outra coisa apagaria o histórico). */
export const isStoreData = (d: unknown) =>
  isObj(d) && isObj(d.settings) && Array.isArray(d.connections) && Array.isArray(d.agents) && Array.isArray(d.conversations) && Array.isArray(d.profiles)

const MAX_CLIP = 50 * 1024 * 1024
const isBytes = (b: unknown) => (b instanceof ArrayBuffer || ArrayBuffer.isView(b)) && (b as ArrayBuffer).byteLength <= MAX_CLIP
const none = (a: unknown[]) => a.length === 0
const isRecord = (x: unknown) => isObj(x)

/**
 * Regra de forma de cada canal (argumentos depois do evento). O main ainda confere escopo e estado por conta própria
 * (autorização do teste, pasta do candidato, skill dentro da pasta de skills).
 */
/** POST-020: cadastro de rotas (agentes, conexões e o destino de cada lado), só com a forma esperada. */
export const isRoutes = (r: unknown): boolean => isObj(r) && Array.isArray(r.agents) && r.agents.length <= 200 && r.agents.every(isAgentDef)
  && Array.isArray(r.connections) && r.connections.length <= 200 && r.connections.every(isConnection)
  && Array.isArray(r.convs) && r.convs.length <= 20_000 && r.convs.every((c) => isObj(c) && id(c.id) && id(c.connectionId) && str(c.path)
    && Array.isArray(c.panes) && c.panes.length === 2 && c.panes.every((p) => isObj(p) && id(p.agentId) && optStr(p.cwd)))

export const PAYLOADS: Record<string, (a: unknown[]) => boolean> = {
  'store:load': none,
  'store:routes': ([r]) => isRoutes(r),
  'store:save': ([d]) => isStoreData(d),
  'store:saveSync': ([d]) => isStoreData(d),
  'store:stats': none,
  'media:scan': none,
  'media:clean': none,
  'data:reveal': ([w]) => w === 'dados' || w === 'anexos',
  'tray:closeToTray': ([on]) => bool(on),
  'app:autoStart': ([on]) => bool(on),
  'agent:run': ([r]) => isRunRequest(r),
  'agent:stop': ([r]) => id(r),
  // Posse das execuções no main (E5 · T23): a tela recarregada lista, retoma e confirma o fim; guarda a cópia das tarefas.
  'agent:active': none,
  'agent:attach': ([r, n]) => id(r) && seqArg(n),
  'agent:ack': ([r]) => id(r),
  'task:put': ([c, t]) => id(c) && isTaskCopy(t),
  'task:snapshot': none,
  'agent:permission': ([r, q, allow]) => id(r) && id(q) && bool(allow),
  'agent:detect': ([c, a]) => isConnection(c) && isAgentDef(a),
  // Leitura efetiva da coordenadora (POST-003): o main decide pela combinação e pela configuração da pasta.
  'agent:readAccess': ([c, a, p]) => isConnection(c) && isAgentDef(a) && str(p),
  'agent:title': ([t, h]) => str(t, 200_000) && helperList(h),
  'agent:summary': ([t, h]) => str(t, 200_000) && helperList(h),
  // Exportação do manifesto (E4 · T17): só um manifesto válido, e o id da tarefa para o nome do arquivo.
  'task:saveManifest': ([json, taskId]) => str(json, 2_000_000) && parseManifest(json) !== null && id(taskId) && /^[\w-]+$/.test(String(taskId)),
  // POST-012: texto que a pessoa viu (até 8.000), um destino da lista fixa, os agentes do projeto e a conexão.
  'agent:suggest': ([r]) => isObj(r) && str(r.text, 8000) && SUGGEST_TO.includes(r.to as string) && Array.isArray(r.agentIds) && r.agentIds.length <= 4 && r.agentIds.every((x) => id(x)) && id(r.connectionId),
  'agent:suggestFolder': ([p, c]) => str(p) && id(c),
  'agent:codexContext': ([s]) => id(s),
  'agent:terminal': ([c, a, cwd, s]) => isConnection(c) && isAgentDef(a) && str(cwd) && optStr(s, 300),
  'agent:login': ([c, a]) => isConnection(c) && isAgentDef(a),
  'git:worktree': ([c, p, b]) => isConnection(c) && str(p) && !!p.trim() && str(b, 200),
  'ext:run': ([c, a, args]) => isConnection(c) && isAgentDef(a) && strList(args, 32),
  'skills:list': ([f]) => str(f, 40),
  'skills:pick': ([f]) => strList(f, 10, 40),
  'skills:install': ([tk, f]) => id(tk) && strList(f, 10, 40),
  'skills:cancel': ([tk]) => id(tk),
  'skills:remove': ([f, s]) => str(f, 40) && id(s),
  'usage:fetch': ([c, a]) => isConnection(c) && isAgentDef(a),
  'import:scan': none,
  'import:messages': ([s, i]) => (s === 'claude' || s === 'codex' || s === 'agy-app') && id(i),
  'shell:stop': ([s]) => id(s),
  'check:authorize': ([r]) => isRecord(r),
  'check:suggest': ([c, p]) => isConnection(c) && str(p),
  'check:run': ([r]) => isObj(r) && (r.task === undefined || isCheckTaskRef(r.task)) && (r.timeoutSec === undefined || Number.isInteger(r.timeoutSec)),
  // REV-006: testes que o main controla (lista e espera do de uma tarefa); nada roda por estes canais.
  'check:active': none,
  'check:attach': ([tk, rev]) => id(tk) && Number.isInteger(rev) && (rev as number) >= 0,
  'git:snapshot': ([cwd]) => str(cwd) && !!cwd.trim(),
  'git:candidate': ([b]) => isRecord(b),
  'git:diff': ([c, cwd]) => isConnection(c) && str(cwd) && !!cwd.trim(),
  'ssh:test': ([c]) => isConnection(c) && c.kind === 'ssh',
  'ssh:dirExists': ([c, p]) => isConnection(c) && str(p) && !!p.trim(),
  'ssh:forget': ([c]) => isConnection(c) && c.kind === 'ssh',
  'secret:encrypt': ([p]) => str(p, 4096),
  'dialog:folder': none,
  'dialog:files': none,
  'dialog:avatar': none,
  'dialog:key': none,
  'clip:save': ([n, b]) => str(n, 300) && isBytes(b),
  'zoom:set': ([f]) => typeof f === 'number' && Number.isFinite(f),
  'theme:set': ([m, r, s]) => (m === 'system' || m === 'light' || m === 'dark') && (r === 'light' || r === 'dark') && optStr(s, 40),
  'lang:set': ([l]) => l === 'pt' || l === 'en',
  'update:status': none,
  'app:version': none,
  'app:signature': none,
  'update:check': none,
  'update:install': none
}

export type GuardResult = { ok: true } | { ok: false; reason: 'sender' | 'payload' | 'channel' }

/** Decide uma mensagem antes de qualquer efeito: canal conhecido, remetente confiável e forma válida, nessa ordem. */
export function guard(channel: string, sender: SenderInfo, args: unknown[], o: AppOrigin): GuardResult {
  const rule = Object.prototype.hasOwnProperty.call(PAYLOADS, channel) ? PAYLOADS[channel] : undefined
  if (!rule) return { ok: false, reason: 'channel' }
  if (!trustedSender(sender, o)) return { ok: false, reason: 'sender' }
  let valid = false
  try { valid = rule(args) } catch { valid = false }
  return valid ? { ok: true } : { ok: false, reason: 'payload' }
}
