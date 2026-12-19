// Teste do projeto pelo processo principal: autoriza o comando que o usuário confirmou no perfil, confere o destino
// e a identidade do script antes de rodar, e devolve um resultado observado (passou, falhou, expirou, cancelado…).
// A interface pede para rodar pelo id da autorização: comando, tempo e projeto vêm daqui, nunca da mensagem.
// Primeira entrega: só Windows local. SSH continua manual até validar permissões e o primeiro uso do host.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { CHECK_LIMITS, readCheckConfig, type CheckReason, type CheckRunResult, type CheckScope } from '../shared/acceptance'
import type { Connection } from '../shared/types'
import { localDir, runShell } from './exec'

const LOCAL: Connection = { id: 'local', name: 'local', kind: 'local' }

// ---------- Identidade do script que o comando roda ----------

export type IdentityItem =
  | { kind: 'script'; file: string; name: string; body: string | null }
  | { kind: 'file'; file: string; sha256: string | null }
/**
 * v 2 (POST-017): cobre o ciclo do gerenciador (pre/pós), a configuração do projeto, a entrada resolvida pelo
 * interpretador e o que o Makefile inclui. `uncovered`: ferramentas instaladas cujo conteúdo o app não confere.
 * Autorização sem v (versão anterior do app) não serve para rodar: pede nova confirmação.
 */
export interface Identity { v?: 2; items: IdentityItem[]; unknown: string[]; uncovered?: string[] }
export const IDENTITY_VERSION = 2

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
const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun']
/** Configuração do projeto que muda como o gerenciador roda o script (shell, scripts ignorados, registro…). */
const MANAGER_CONFIG: Record<string, string[]> = { npm: ['.npmrc'], pnpm: ['.npmrc', 'pnpm-workspace.yaml'], yarn: ['.yarnrc', '.yarnrc.yml'], bun: ['bunfig.toml'] }
/** Opções que fazem o gerenciador rodar scripts de outra pasta: o app não confere essas pastas. */
const ELSEWHERE = /^(--workspaces?|--ws|-w|--prefix|--filter|-F|--recursive|-r|--dir|-C|--cwd|--workspace-root|--include-workspace-root)(=|$)/
/** Interpretadores: a entrada é um arquivo do projeto (conferido) ou código na própria linha. */
const INTERPRETERS = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'python', 'python3', 'py', 'ruby', 'perl', 'php', 'bash', 'sh', 'pwsh', 'powershell', 'cmd'])
const PRELOAD = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader'])
const INLINE = new Set(['-e', '--eval', '-p', '--print', '-c', '-Command', '-command', '/c', '/C'])
const SHELLS = new Set(['bash', 'sh', 'cmd', 'pwsh', 'powershell'])
const NODE_EXT = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '/index.js', '/index.mjs', '/index.ts']
const BUILTINS = new Set(['echo', 'cd', 'exit', 'set', 'export', 'true', 'false', 'rem', 'cls', 'pushd', 'popd', 'call', 'exit /b'])

/** Script do package.json que o gerenciador de pacotes roda ('?x' = talvez script, talvez comando do gerenciador). */
function packageScript(tokens: string[]): string | null {
  const p = prog(tokens[0])
  const end = tokens.indexOf('--')
  const args = (end < 0 ? tokens : tokens.slice(0, end)).slice(1).filter((a) => !a.startsWith('-'))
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

/** Nome do que a identidade confere, para o usuário: 'package.json › pretest', '.npmrc', 'scripts/run.js'. */
export const itemLabel = (i: IdentityItem) => i.kind === 'script' ? `${i.file} › ${i.name}` : i.file

/**
 * O que identifica o verificador nesta pasta: os scripts do package.json que o gerenciador roda (pre, o próprio,
 * pós, e o que eles citam), a configuração do gerenciador no projeto, o Makefile e o que ele inclui ou cita nas
 * receitas, e o conteúdo de cada arquivo de script citado no comando (com a entrada que o interpretador resolve).
 * Ferramentas instaladas (pytest, vitest, cargo test) não têm script do projeto a conferir: ficam em `uncovered`.
 * Nada é executado aqui.
 */
export function commandIdentity(command: string, dir: string, depth = 0, seen = new Set<string>()): Identity {
  const items: IdentityItem[] = [], unknown: string[] = [], uncovered: string[] = []
  const merge = (sub: Identity) => { items.push(...sub.items); unknown.push(...sub.unknown); uncovered.push(...(sub.uncovered ?? [])) }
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
  /** Nome como no comando: caminho absoluto fica absoluto; relativo, relativo à pasta (igual na worktree). */
  const shown = (tok: string, abs: string) => isAbsolute(tok) ? abs.replace(/\\/g, '/') : rel(dir, abs)
  const addFile = (tok: string, abs: string, hash = true) => items.push({ kind: 'file', file: shown(tok, abs), sha256: hash ? sha(abs) : null })
  /** Arquivo que o interpretador carrega: o caminho como está ou, sem extensão, o que o node resolveria. */
  const resolveEntry = (tok: string) => {
    const abs = isAbsolute(tok) ? tok : resolve(dir, tok)
    if (isFile(abs)) return abs
    for (const ext of NODE_EXT) if (isFile(abs + ext)) return abs + ext
    return null
  }
  const pathLike = (tok: string) => /[\\/]/.test(tok) || SCRIPT_EXT.test(tok)
  /** Arquivos de script citados como argumento (os que existem, ou os de extensão de script que ainda não existem). */
  const cited = (tokens: string[]) => {
    for (const raw of tokens) {
      const tok = raw.includes('=') && raw.startsWith('-') ? raw.slice(raw.indexOf('=') + 1) : raw
      if (!tok || tok.startsWith('-') || tok.includes('$') || /^[a-z][\w+.-]*:\/\//i.test(tok) || /[*?[\]]/.test(tok) || !pathLike(tok)) continue
      const abs = isAbsolute(tok) ? tok : resolve(dir, tok)
      if (isDir(abs)) continue
      const found = isFile(abs) ? abs : resolveEntry(tok)
      if (found) { addFile(tok, found); continue }
      if (SCRIPT_EXT.test(tok)) addFile(tok, abs, false)
    }
  }
  const makefile = (file: string, d: number, chain: Set<string>) => {
    const abs = join(dir, file)
    items.push({ kind: 'file', file: rel(dir, abs), sha256: sha(abs) })
    let text = ''
    try { text = readFileSync(abs, 'utf8') } catch { return }
    for (const line of text.split(/\r?\n/)) {
      const inc = /^\s*-?s?include\s+(.+)$/.exec(line)
      if (inc) {
        for (const f of inc[1].trim().split(/\s+/)) {
          if (/[$*?[]/.test(f)) { unknown.push(`${file}: include ${f}`); continue }
          if (chain.has(f)) continue
          if (d >= 3) { unknown.push(`${file}: include ${f}`); continue }
          makefile(f, d + 1, new Set([...chain, f]))
        }
        continue
      }
      if (line.startsWith('\t')) {
        const recipe = line.trim().replace(/^[@+-]+/, '')
        if (recipe && depth < 3) merge(commandIdentity(recipe, dir, depth + 1, seen))
      }
    }
  }
  for (const all of splitCommand(command)) {
    // Atribuições e envoltórios (A=1, cross-env, env) não mudam o que roda depois deles.
    let s = 0
    while (s < all.length && (/^[A-Za-z_][\w]*=/.test(all[s]) || ['cross-env', 'env'].includes(prog(all[s])))) s++
    const tokens = all.slice(s)
    if (!tokens.length) continue
    const p = prog(tokens[0])
    let name = packageScript(tokens)
    if (name?.startsWith('?')) name = typeof scripts()[name.slice(1)] === 'string' ? name.slice(1) : null
    if (name) {
      const end = tokens.indexOf('--')
      const own = end < 0 ? tokens : tokens.slice(0, end)
      const away = own.find((t) => ELSEWHERE.test(t))
      if (away) { unknown.push(away.split('=')[0]); continue }
      // POST-017: o gerenciador roda pre<nome>, <nome> e post<nome>, nessa ordem; os que não existem ficam com corpo nulo
      // (criados depois da autorização, mudam a identidade).
      for (const step of [`pre${name}`, name, `post${name}`]) {
        const body = scripts()[step]
        items.push({ kind: 'script', file: 'package.json', name: step, body: typeof body === 'string' ? body : null })
        if (typeof body !== 'string' || seen.has(`script:${step}`)) continue
        if (depth >= 3) { unknown.push(`script:${step}`); continue }
        merge(commandIdentity(body, dir, depth + 1, new Set([...seen, `script:${step}`])))
      }
      for (const f of MANAGER_CONFIG[p] ?? []) items.push({ kind: 'file', file: f, sha256: sha(join(dir, f)) })
      continue
    }
    if (/^(make|nmake|gmake|mingw32-make)$/.test(p)) {
      // Nome exato como está na pasta (no Windows, isFile('makefile') também acha 'Makefile').
      const names = (() => { try { return readdirSync(dir) } catch { return [] as string[] } })()
      const mf = MAKEFILES.find((m) => names.includes(m)) ?? 'Makefile'
      if (seen.has(`make:${mf}`)) continue
      seen = new Set([...seen, `make:${mf}`])
      makefile(mf, 0, new Set([mf]))
      continue
    }
    if (INTERPRETERS.has(p)) {
      // Entrada do interpretador: o primeiro argumento que não é opção (resolvido como o node resolveria), os módulos
      // carregados antes (-r, --import) e código na própria linha (-e, -c), que já está no comando autorizado.
      let entry = false
      for (let i = 1; i < tokens.length; i++) {
        const tk = tokens[i]
        if (INLINE.has(tk)) {
          // Shell com -c / /c: o resto é outra linha de comando. Interpretador com -e / -c: código na própria linha.
          if (SHELLS.has(p) && depth < 3) merge(commandIdentity(tokens.slice(i + 1).join(' '), dir, depth + 1, seen))
          entry = true; break
        }
        if (tk === '-m' && tokens[i + 1]) { uncovered.push(`${p} -m ${tokens[i + 1]}`); entry = true; break }
        if (PRELOAD.has(tk) && tokens[i + 1]) {
          const v = tokens[++i]
          if (pathLike(v) || v.startsWith('.')) { const f = resolveEntry(v); addFile(v, f ?? (isAbsolute(v) ? v : resolve(dir, v)), !!f) }
          else uncovered.push(`${p} ${tk} ${v}`)
          continue
        }
        if (tk.startsWith('-')) continue
        if (!entry && !/[*?[\]]/.test(tk) && !tk.includes('$')) {
          entry = true
          const f = resolveEntry(tk), abs = isAbsolute(tk) ? tk : resolve(dir, tk)
          if (f) addFile(tk, f)
          else if (!isDir(abs)) addFile(tk, abs, false)
          continue
        }
        cited([tk])
      }
      continue
    }
    if (pathLike(tokens[0])) { cited(tokens); continue }
    // Ferramenta instalada (vitest, pytest, cargo, npx playwright): o app confere o que o comando cita, não a ferramenta.
    if (!BUILTINS.has(p) && !tokens[0].includes('$')) {
      const args = tokens.slice(1).filter((a) => !a.startsWith('-'))
      uncovered.push(p === 'npx' || p === 'bunx' || MANAGERS.includes(p) ? [p, ...args.slice(0, MANAGERS.includes(p) ? 2 : 1)].join(' ') : p)
    }
    cited(tokens.slice(1))
  }
  // Mesma entrada citada duas vezes (npm run build chamado por dois scripts) conta uma vez.
  const keyed = new Map<string, IdentityItem>()
  for (const i of items) if (!keyed.has(itemLabel(i))) keyed.set(itemLabel(i), i)
  return { v: IDENTITY_VERSION, items: [...keyed.values()], unknown: [...new Set(unknown)], uncovered: [...new Set(uncovered)] }
}

/** Mesmo verificador? 'same', 'changed' (script diferente) ou 'unknown' (não deu para conferir). */
export function compareIdentity(before: Identity, now: Identity): 'same' | 'changed' | 'unknown' {
  if (before.v !== IDENTITY_VERSION || before.unknown.length || now.unknown.length) return 'unknown'
  return JSON.stringify(before.items) === JSON.stringify(now.items) ? 'same' : 'changed'
}

/** O que foi conferido e o que mudou, para o recibo do teste (só nomes de arquivo e de script, nunca conteúdo). */
export function identityScope(before: Identity, now: Identity): CheckScope {
  const scope: CheckScope = { checked: now.items.map(itemLabel), unchecked: now.uncovered ?? [] }
  if (before.v !== IDENTITY_VERSION) return { ...scope, outdated: true }
  if (before.unknown.length || now.unknown.length) return { ...scope, unknown: [...new Set([...before.unknown, ...now.unknown])] }
  const was = new Map(before.items.map((i) => [itemLabel(i), JSON.stringify(i)]))
  const is = new Map(now.items.map((i) => [itemLabel(i), JSON.stringify(i)]))
  const changed = [...new Set([...was.keys(), ...is.keys()])].filter((k) => was.get(k) !== is.get(k))
  return changed.length ? { ...scope, changed } : scope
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
  /** POST-004: o que falta do tempo total da tarefa (ms), contado da chegada do pedido. Só encurta. */
  deadlineMs?: number
  /** POST-004: fim do tempo total da tarefa (epoch ms, o mesmo relógio da máquina). Vale no lugar de deadlineMs. */
  deadlineAt?: number
  /** Comando que a tarefa exige (revalidação de POST-001): autorização de outro comando é recusada. */
  command?: string
  /**
   * REV-003: limite individual do teste congelado na tarefa (s). Só encurta o da autorização: um ajuste posterior do
   * perfil (por exemplo de 5 s para 600 s) não alonga o teste de uma tarefa que começou com 5 s.
   */
  timeoutSec?: number
}
const notRun = (reason: CheckReason, detail?: string, extra: Partial<CheckRunResult> = {}): CheckRunResult => ({ status: 'not_run', reason, detail, ...extra })

/** Roda o teste autorizado na pasta pedida, depois de conferir plataforma, autorização, destino e script. */
export async function runAuthorizedCheck(store: CheckAuthStore, req: RunCheckRequest, o: {
  platform?: string; onKill?: (kill: () => void) => void; listWorktrees?: (root: string) => Promise<string[]>
  /** Relógio (os testes usam um sintético). */
  now?: () => number
  /** Digest atual do candidato na pasta (null: não deu para capturar). */
  bind?: () => Promise<string | null>
} = {}): Promise<CheckRunResult> {
  if ((o.platform ?? process.platform) !== 'win32') return notRun('unsupported')
  // POST-004: o prazo da tarefa vale para a operação inteira (destino, script, leitura do candidato e execução).
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const end = num(req?.deadlineAt) ? req.deadlineAt : num(req?.deadlineMs) && req.deadlineMs > 0 ? Date.now() + Math.ceil(req.deadlineMs) : undefined
  const late = (extra: Partial<CheckRunResult> = {}) => notRun('deadline', 'o tempo total da tarefa acabou antes de o teste começar', { ...extra, deadline: true })
  if (end !== undefined && Date.now() >= end) return late()
  const auth = typeof req?.authId === 'string' ? store.get(req.authId) : undefined
  if (!auth) return notRun('not_authorized')
  // REV-003: o limite que vale é o menor entre o autorizado e o congelado na tarefa (o pedido nunca alonga).
  const asked = typeof req.timeoutSec === 'number' && Number.isInteger(req.timeoutSec) && req.timeoutSec >= CHECK_LIMITS.timeoutMin ? req.timeoutSec : undefined
  const base = { command: auth.command, timeoutSec: asked !== undefined ? Math.min(asked, auth.timeoutSec) : auth.timeoutSec }
  if (typeof req.command === 'string' && req.command.trim() && req.command.trim() !== auth.command) return notRun('not_authorized', 'a autorização é de outro comando', base)
  const cwd = typeof req.cwd === 'string' ? await allowedDestination(req.cwd, auth.root, o.listWorktrees) : null
  if (!cwd) return notRun('destination', auth.root, { ...base, cwd: req.cwd })
  // POST-017: o recibo diz o que foi conferido, o que mudou e o que ficou de fora (ferramentas instaladas).
  const now = commandIdentity(auth.command, cwd)
  const scope = identityScope(auth.identity, now)
  const cmp = compareIdentity(auth.identity, now)
  if (cmp === 'changed') return notRun('script_changed', undefined, { ...base, cwd, scope })
  if (cmp === 'unknown') return notRun('identity_unknown', undefined, { ...base, cwd, scope })
  // Vínculo com o candidato (E2): a pasta tem de ser o que foi entregue antes de rodar e continuar sendo depois.
  const expect = typeof req.expect === 'string' && req.expect ? req.expect : undefined
  if (expect && o.bind) {
    const cur = await o.bind()
    if (cur !== expect) return notRun('candidate_changed', cur === null ? 'não deu para ler o candidato na pasta' : 'a pasta mudou depois da entrega', { ...base, cwd, scope })
  }
  let killed = false
  // POST-004: o saldo é recalculado aqui, depois das esperas (destino, script e leitura do candidato) e logo antes de
  // começar o processo. Sem saldo, nenhum processo começa. Com saldo, o prazo é o menor entre o do teste e o que falta.
  const own = base.timeoutSec * 1000
  const left = end !== undefined ? end - Date.now() : undefined
  if (left !== undefined && left <= 0) return late({ ...base, cwd })
  const limit = left !== undefined && left < own ? Math.ceil(left) : own
  const r = await runShell(LOCAL, cwd, auth.command, limit, undefined, false, (kill) => o.onKill?.(() => { killed = true; kill() }))
  // Revalidação (item 6): hora em que o verificador terminou, antes da leitura posterior do candidato no Git.
  const endedAt = (o.now ?? Date.now)()
  const output = (r.stdout + (r.stderr ? `\n--- stderr ---\n${r.stderr}` : '')).trim().slice(-4000)
  const status = killed ? 'cancelled' : r.timedOut ? 'timed_out' : r.code === 0 ? 'passed' : 'failed'
  const done = { exitCode: r.code, timedOut: r.timedOut, durationMs: r.durationMs, output, endedAt, ...base, cwd, scope, ...(r.timedOut && !killed && limit < own ? { deadline: true } : {}) }
  if (!expect || !o.bind) return { status, ...done }
  const after = await o.bind()
  // 4ª rodada: o Parar chegou durante a conferência do Git, depois de o processo terminar. A parada vale até o registro
  // final: o resultado volta sem valor de teste (nem verde nem veto), para nunca liberar confirmação.
  if (killed && status !== 'cancelled') return { status: 'unknown', reason: 'error', detail: 'Parado durante a conferência do Git; o resultado não vale como teste.', ...done }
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
