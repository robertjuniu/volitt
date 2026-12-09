// Teste do projeto pelo processo principal: autoriza o comando que o usuário confirmou no perfil, confere o destino
// e a identidade do script antes de rodar, e devolve um resultado observado (passou, falhou, expirou, cancelado…).
// A interface pede para rodar pelo id da autorização: comando, tempo e projeto vêm daqui, nunca da mensagem.
// Primeira entrega: só Windows local. SSH continua manual até validar permissões e o primeiro uso do host.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { CHECK_LIMITS, readCheckConfig, type CheckReason, type CheckRunResult } from '../shared/acceptance'
import type { Connection } from '../shared/types'
import { localDir, runShell } from './exec'

const LOCAL: Connection = { id: 'local', name: 'local', kind: 'local' }

// ---------- Identidade do script que o comando roda ----------

export type IdentityItem =
  | { kind: 'script'; file: string; name: string; body: string | null }
  | { kind: 'file'; file: string; sha256: string | null }
export interface Identity { items: IdentityItem[]; unknown: string[] }

/** Divide a linha de comando em trechos (&&, ||, ;, |, &) e cada trecho em palavras, respeitando aspas. */
export function splitCommand(cmd: string): string[][] {
  const segs: string[][] = []
  let seg: string[] = [], tok = '', quote = '', has = false
  const endTok = () => { if (has) seg.push(tok); tok = ''; has = false }
  const endSeg = () => { endTok(); if (seg.length) segs.push(seg); seg = [] }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (quote) { if (ch === quote) quote = ''; else tok += ch; continue }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue }
    if (ch === '&' || ch === '|' || ch === ';') { endSeg(); if (cmd[i + 1] === ch) i++; continue }
    if (/\s/.test(ch)) { endTok(); continue }
    tok += ch; has = true
  }
  endSeg()
  return segs
}

const prog = (t: string) => basename(t.replace(/\\/g, '/')).toLowerCase().replace(/\.(cmd|exe|ps1|bat)$/, '')
const SCRIPT_EXT = /\.(c?js|mjs|[cm]?ts|py|ps1|psm1|sh|bat|cmd|rb|pl|php)$/i
const MAKEFILES = ['GNUmakefile', 'makefile', 'Makefile']

/** Script do package.json que o gerenciador de pacotes roda ('?x' = talvez script, talvez comando do gerenciador). */
function packageScript(tokens: string[]): string | null {
  const p = prog(tokens[0])
  const args = tokens.slice(1).filter((a) => !a.startsWith('-'))
  const [sub, name] = args
  if (p === 'npm') return ['test', 't', 'tst'].includes(sub) ? 'test' : ['run', 'run-script', 'rum', 'urn'].includes(sub) ? name ?? null : sub === 'start' ? 'start' : null
  if (p === 'pnpm' || p === 'yarn') return sub === 'test' || sub === 't' ? 'test' : sub === 'run' || sub === 'run-script' ? name ?? null : sub ? `?${sub}` : null
  if (p === 'bun') return sub === 'run' ? name ?? null : null
  return null
}

const sha = (file: string) => { try { return createHash('sha256').update(readFileSync(file)).digest('hex') } catch { return null } }
const isFile = (p: string) => { try { return statSync(p).isFile() } catch { return false } }
const isDir = (p: string) => { try { return statSync(p).isDirectory() } catch { return false } }
const rel = (dir: string, p: string) => relative(dir, p).replace(/\\/g, '/') || '.'

/**
 * O que identifica o verificador nesta pasta: o corpo do script do package.json (e o que ele cita), o Makefile
 * para make, e o conteúdo de cada arquivo de script citado no comando. Ferramentas globais (pytest, cargo test,
 * go test) não têm script do projeto a conferir. Nada é executado aqui.
 */
export function commandIdentity(command: string, dir: string, depth = 0, seen = new Set<string>()): Identity {
  const items: IdentityItem[] = [], unknown: string[] = []
  let pkg: Record<string, unknown> | null | undefined
  const scripts = () => {
    if (pkg === undefined) {
      const f = join(dir, 'package.json')
      if (!existsSync(f)) pkg = null
      else try { pkg = JSON.parse(readFileSync(f, 'utf8')) } catch { pkg = null; unknown.push('package.json') }
    }
    const s = pkg?.scripts
    return s && typeof s === 'object' ? (s as Record<string, unknown>) : {}
  }
  for (const tokens of splitCommand(command)) {
    let name = packageScript(tokens)
    if (name?.startsWith('?')) name = typeof scripts()[name.slice(1)] === 'string' ? name.slice(1) : null
    if (name) {
      const body = scripts()[name]
      items.push({ kind: 'script', file: 'package.json', name, body: typeof body === 'string' ? body : null })
      if (typeof body === 'string' && !seen.has(`script:${name}`)) {
        if (depth >= 3) unknown.push(`script:${name}`)
        else {
          const sub = commandIdentity(body, dir, depth + 1, new Set([...seen, `script:${name}`]))
          items.push(...sub.items); unknown.push(...sub.unknown)
        }
      }
      continue
    }
    if (/^(make|nmake|gmake|mingw32-make)$/.test(prog(tokens[0]))) {
      // Nome exato como está na pasta (no Windows, isFile('makefile') também acha 'Makefile').
      const names = (() => { try { return readdirSync(dir) } catch { return [] as string[] } })()
      const mf = MAKEFILES.find((m) => names.includes(m)) ?? 'Makefile'
      items.push({ kind: 'file', file: mf, sha256: sha(join(dir, mf)) })
      continue
    }
    for (const raw of tokens) {
      const tok = raw.includes('=') && raw.startsWith('-') ? raw.slice(raw.indexOf('=') + 1) : raw
      if (!tok || tok.startsWith('-') || /^[a-z][\w+.-]*:\/\//i.test(tok) || /[*?[\]]/.test(tok)) continue
      const pathLike = /[\\/]/.test(tok) || SCRIPT_EXT.test(tok)
      if (!pathLike) continue
      const abs = isAbsolute(tok) ? tok : resolve(dir, tok)
      if (isDir(abs)) continue
      if (!isFile(abs) && !SCRIPT_EXT.test(tok)) continue
      items.push({ kind: 'file', file: isAbsolute(tok) ? abs.replace(/\\/g, '/') : rel(dir, abs), sha256: sha(abs) })
    }
  }
  return { items, unknown }
}

/** Mesmo verificador? 'same', 'changed' (script diferente) ou 'unknown' (não deu para conferir). */
export function compareIdentity(before: Identity, now: Identity): 'same' | 'changed' | 'unknown' {
  if (before.unknown.length || now.unknown.length) return 'unknown'
  return JSON.stringify(before.items) === JSON.stringify(now.items) ? 'same' : 'changed'
}

// ---------- Destino ----------

const canon = (p: string) => { try { return realpathSync.native(localDir(p)) } catch { return null } }
const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** Worktrees do repositório (git worktree list), por argumentos: nada passa por shell. */
export function gitWorktrees(root: string): Promise<string[]> {
  return new Promise((res) => execFile('git', ['-C', root, 'worktree', 'list', '--porcelain'], { timeout: 20000, windowsHide: true }, (err, out) =>
    res(err ? [] : String(out).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim()))))
}

/** O teste só roda na pasta do projeto autorizado ou numa worktree dele (a pasta da implementadora). */
export async function allowedDestination(cwd: string, root: string, list = gitWorktrees): Promise<string | null> {
  const c = canon(cwd), r = canon(root)
  if (!c || !r) return null
  if (samePath(c, r)) return c
  for (const w of await list(r)) { const cw = canon(w); if (cw && samePath(cw, c)) return c }
  return null
}

// ---------- Autorizações ----------

export interface CheckAuth {
  id: string; profileId: string; root: string; command: string; timeoutSec: number; identity: Identity; createdAt: number
}
export interface AuthorizeRequest { profileId: string; connection: Connection; path: string; command: string; timeoutSec: number }
export type AuthorizeResult = { ok: true; authId: string } | { ok: false; reason: CheckReason | 'invalid'; error?: string }

/** Autorizações dadas pelo usuário ao salvar o projeto; as antigas ficam para as execuções que já as fixaram. */
export class CheckAuthStore {
  private list: CheckAuth[] = []
  private file?: string
  private platform: string
  constructor(file?: string, platform: string = process.platform) {
    this.file = file; this.platform = platform
    if (file) try { const j = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(j)) this.list = j } catch { /* sem autorizações ainda */ }
  }
  get(id: string) { return this.list.find((a) => a.id === id) }

  authorize(req: AuthorizeRequest): AuthorizeResult {
    if (req?.connection?.kind !== 'local' || this.platform !== 'win32') return { ok: false, reason: 'unsupported' }
    if (typeof req.profileId !== 'string' || !req.profileId || typeof req.command !== 'string' || typeof req.path !== 'string') return { ok: false, reason: 'invalid' }
    const { config, problems } = readCheckConfig({ testCommand: req.command, testTimeoutSec: req.timeoutSec, maxRounds: CHECK_LIMITS.roundsMin })
    if (!config.command || problems.length) return { ok: false, reason: 'invalid' }
    const root = canon(req.path)
    if (!root || !isDir(root)) return { ok: false, reason: 'destination' }
    const identity = commandIdentity(config.command, root)
    const same = this.list.find((a) => a.profileId === req.profileId && a.root === root && a.command === config.command && a.timeoutSec === config.timeoutSec
      && JSON.stringify(a.identity) === JSON.stringify(identity))
    if (same) return { ok: true, authId: same.id }
    const auth: CheckAuth = { id: randomUUID(), profileId: req.profileId, root, command: config.command, timeoutSec: config.timeoutSec, identity, createdAt: Date.now() }
    // Guarda as 5 mais recentes de cada projeto.
    const mine = this.list.filter((a) => a.profileId === req.profileId)
    const drop = new Set(mine.slice(0, Math.max(0, mine.length - 4)).map((a) => a.id))
    this.list = [...this.list.filter((a) => !drop.has(a.id)), auth]
    this.save()
    return { ok: true, authId: auth.id }
  }

  private save() {
    if (!this.file) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file + '.tmp', JSON.stringify(this.list, null, 1)); renameSync(this.file + '.tmp', this.file)
    } catch { /* a autorização vale nesta sessão mesmo sem gravar */ }
  }
}

// ---------- Execução ----------

export interface RunCheckRequest {
  authId: string; cwd: string
  /** Digest do candidato entregue: o teste só vale se a pasta for esse candidato antes e depois de rodar. */
  expect?: string
}
const notRun = (reason: CheckReason, detail?: string, extra: Partial<CheckRunResult> = {}): CheckRunResult => ({ status: 'not_run', reason, detail, ...extra })

/** Roda o teste autorizado na pasta pedida, depois de conferir plataforma, autorização, destino e script. */
export async function runAuthorizedCheck(store: CheckAuthStore, req: RunCheckRequest, o: {
  platform?: string; onKill?: (kill: () => void) => void; listWorktrees?: (root: string) => Promise<string[]>
  /** Digest atual do candidato na pasta (null: não deu para capturar). */
  bind?: () => Promise<string | null>
} = {}): Promise<CheckRunResult> {
  if ((o.platform ?? process.platform) !== 'win32') return notRun('unsupported')
  const auth = typeof req?.authId === 'string' ? store.get(req.authId) : undefined
  if (!auth) return notRun('not_authorized')
  const base = { command: auth.command, timeoutSec: auth.timeoutSec }
  const cwd = typeof req.cwd === 'string' ? await allowedDestination(req.cwd, auth.root, o.listWorktrees) : null
  if (!cwd) return notRun('destination', auth.root, { ...base, cwd: req.cwd })
  const cmp = compareIdentity(auth.identity, commandIdentity(auth.command, cwd))
  if (cmp === 'changed') return notRun('script_changed', undefined, { ...base, cwd })
  if (cmp === 'unknown') return notRun('identity_unknown', undefined, { ...base, cwd })
  // Vínculo com o candidato (E2): a pasta tem de ser o que foi entregue antes de rodar e continuar sendo depois.
  const expect = typeof req.expect === 'string' && req.expect ? req.expect : undefined
  if (expect && o.bind) {
    const now = await o.bind()
    if (now !== expect) return notRun('candidate_changed', now === null ? 'não deu para ler o candidato na pasta' : 'a pasta mudou depois da entrega', { ...base, cwd })
  }
  let killed = false
  const r = await runShell(LOCAL, cwd, auth.command, auth.timeoutSec * 1000, undefined, false, (kill) => o.onKill?.(() => { killed = true; kill() }))
  const output = (r.stdout + (r.stderr ? `\n--- stderr ---\n${r.stderr}` : '')).trim().slice(-4000)
  const status = killed ? 'cancelled' : r.timedOut ? 'timed_out' : r.code === 0 ? 'passed' : 'failed'
  const done = { exitCode: r.code, timedOut: r.timedOut, durationMs: r.durationMs, output, ...base, cwd }
  if (!expect || !o.bind) return { status, ...done }
  const after = await o.bind()
  if (after === expect) return { status, ...done, candidate: expect }
  // A pasta mudou durante o teste (o próprio teste ou outra coisa): falha continua falha; sucesso não vale para o candidato.
  return status === 'passed' ? { status: 'unknown', reason: 'candidate_changed', detail: 'a pasta mudou durante o teste', ...done }
    : { status, ...done, detail: 'a pasta mudou durante o teste' }
}

// ---------- Sugestão ----------

/** Comando de teste sugerido pelos arquivos da pasta. Só lê arquivos: nada roda até o usuário confirmar. */
export function suggestCheck(dir: string): { command: string; source: string } | null {
  const d = localDir(dir)
  const has = (f: string) => isFile(join(d, f))
  if (has('package.json')) {
    try {
      const test = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'))?.scripts?.test
      if (typeof test === 'string' && test.trim() && !/no test specified/i.test(test)) {
        const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun run' : 'npm'
        return { command: `${pm} test`, source: 'package.json' }
      }
    } catch { /* package.json inválido: sem sugestão */ }
  }
  if (has('Cargo.toml')) return { command: 'cargo test', source: 'Cargo.toml' }
  if (has('go.mod')) return { command: 'go test ./...', source: 'go.mod' }
  if (has('pytest.ini') || has('conftest.py') || (has('pyproject.toml') && /pytest/.test(readFileSync(join(d, 'pyproject.toml'), 'utf8')))) return { command: 'pytest', source: has('pytest.ini') ? 'pytest.ini' : 'pyproject.toml' }
  return null
}
