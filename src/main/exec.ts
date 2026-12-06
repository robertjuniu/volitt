// Execução de processos: local (Windows/Unix) ou remota via SSH.
import { spawn, execFile, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { safeStorage } from 'electron'
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2'
import type { AgentDef, CmdResult, Connection } from '../shared/types'
import { getLang, t } from '../shared/i18n'

export interface Proc {
  write(s: string): void
  end(): void
  kill(): void
  onLine(cb: (line: string) => void): void
  onStderr(cb: (text: string) => void): void
  done: Promise<number | null>
}

const isWin = process.platform === 'win32'

function lineSplitter(cb: (l: string) => void) {
  let buf = ''
  return {
    push(chunk: string) {
      buf += chunk
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) { cb(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1) }
    },
    flush() { if (buf) cb(buf.replace(/\r$/, '')); buf = '' }
  }
}

// ---------- Local ----------

/** Lugares comuns de instalação, além do PATH. */
function localCandidates(cmd: string): string[] {
  const h = homedir(), la = process.env.LOCALAPPDATA ?? join(h, 'AppData', 'Local'), ad = process.env.APPDATA ?? join(h, 'AppData', 'Roaming')
  const list = [join(h, '.local', 'bin', `${cmd}.exe`), join(ad, 'npm', `${cmd}.cmd`), join(h, '.bun', 'bin', `${cmd}.exe`), join(la, cmd, 'bin', `${cmd}.exe`), join(la, 'Programs', 'OpenAI', 'Codex', 'bin', `${cmd}.exe`)]
  if (cmd === 'claude') {
    // CLI oficial que acompanha o app Claude para desktop (versão mais nova primeiro).
    try {
      for (const d of readdirSync(join(la, 'Claude-Data')).filter((n) => n.startsWith('claude_'))) {
        const base = join(la, 'Claude-Data', d, 'claude-code')
        const vers = readdirSync(base).filter((v) => /^\d/.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        for (const v of vers) for (const hsh of readdirSync(join(base, v))) list.push(join(base, v, hsh, 'claude.exe'))
      }
    } catch { /* não instalado */ }
  }
  return list
}

export async function resolveLocal(cmd: string): Promise<string | null> {
  if (/[\\/]/.test(cmd)) return existsSync(cmd) ? cmd : null
  if (isWin) {
    const found = await new Promise<string[]>((res) =>
      execFile('where.exe', [cmd], { windowsHide: true }, (_e, out) => res(String(out ?? '').split(/\r?\n/).filter(Boolean))))
    const pick = found.find((p) => /\.(exe|cmd|bat)$/i.test(p))
    if (pick) return pick
  } else {
    const found = await new Promise<string>((res) => execFile('sh', ['-lc', `command -v ${cmd}`], (_e, out) => res(String(out ?? '').trim())))
    if (found) return found
  }
  return localCandidates(cmd).find((p) => { try { return statSync(p).isFile() } catch { return false } }) ?? null
}

/**
 * Linha do cmd.exe para um .cmd/.bat: `""arquivo" "arg" …"`. Cada argumento vai entre aspas, para & | < > ^ não virarem comando.
 * " é dobrado (o cmd continua dentro das aspas e o programa final lê uma aspa literal); \ antes de aspas também é dobrado;
 * % vira %%cd:~,% (o pedaço %cd:~,% expande para vazio), para o cmd não trocar %VAR% pelo valor; vale também para o caminho do arquivo,
 * que não tem aspas (o Windows não as aceita em nomes). Quebra de linha cortaria o comando.
 */
function cmdLine(path: string, args: string[]): string {
  const pct = (s: string) => s.replace(/%/g, '%%cd:~,%')
  const q = (a: string) => {
    if (/[\r\n\0]/.test(a)) throw new Error(t('Argumento inválido.'))
    return `"${pct(a.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1'))}"`
  }
  return `""${pct(path)}"${args.map((a) => ' ' + q(a)).join('')}"`
}

/** spawn sem shell. No Windows, .cmd/.bat (os CLIs do npm) só rodam pelo cmd.exe, então vão com a linha montada em cmdLine. */
function spawnFile(path: string, args: string[], opts: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
  if (!isWin || !/\.(cmd|bat)$/i.test(path)) return spawn(path, args, opts)
  return spawn('cmd.exe', ['/d', '/e:on', '/v:off', '/s', '/c', cmdLine(path, args)], { ...opts, windowsVerbatimArguments: true })
}

function spawnLocal(path: string, args: string[], cwd: string): Proc {
  const child = spawnFile(path, args, { cwd, windowsHide: true })
  const lines: ((l: string) => void)[] = [], errs: ((t: string) => void)[] = []
  const sp = lineSplitter((l) => lines.forEach((f) => f(l)))
  child.stdout.setEncoding('utf8').on('data', (d) => sp.push(d))
  child.stderr.setEncoding('utf8').on('data', (d) => errs.forEach((f) => f(d)))
  child.stdin.on('error', () => { /* processo já terminou */ })
  const done = new Promise<number | null>((res) => {
    child.on('error', (e) => { errs.forEach((f) => f(String(e.message))); res(-1) })
    child.on('close', (code) => { sp.flush(); res(code) })
  })
  return {
    write: (s) => { if (!child.stdin.destroyed) child.stdin.write(s) },
    end: () => child.stdin.end(),
    kill: () => {
      if (child.exitCode !== null || !child.pid) return
      if (isWin) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
      else child.kill('SIGTERM')
    },
    onLine: (cb) => lines.push(cb),
    onStderr: (cb) => errs.push(cb),
    done
  }
}

// ---------- SSH ----------

const pool = new Map<string, Promise<Client>>()
export const learnedFingerprints = new Map<string, string>()

function decryptPassword(enc?: string): string | undefined {
  if (!enc) return undefined
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')) } catch { return undefined }
}

/** Lê o ~/.ssh/config (o mesmo que o ssh do sistema, o Claude Code e o Codex usam). */
const readSshConfig = () => { try { return readFileSync(join(homedir(), '.ssh', 'config'), 'utf8') } catch { return '' } }

/**
 * Campos do bloco `Host <apelido>` do ~/.ssh/config. Como no ssh, vale o primeiro valor de cada campo.
 * shortcut: só apelidos exatos (sem curingas * ?, Match nem Include), quando alguém precisar, usar um parser completo.
 */
export function sshAlias(alias: string, text = readSshConfig()) {
  const out: { host?: string; user?: string; port?: number; keyPath?: string } = {}
  let on = false
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.trim().match(/^(\w+)\s*(?:=\s*|\s)\s*(.+)$/)
    if (!m || raw.trim().startsWith('#')) continue
    const k = m[1].toLowerCase(), v = m[2].trim().replace(/^"(.*)"$/, '$1')
    if (k === 'host' || k === 'match') { on = k === 'host' && v.split(/\s+/).includes(alias); continue }
    if (!on) continue
    if (k === 'hostname') out.host ??= v
    else if (k === 'user') out.user ??= v
    else if (k === 'port') out.port ??= Number(v) || undefined
    else if (k === 'identityfile') out.keyPath ??= v.replace(/^~(?=[\\/])/, homedir())
  }
  return out
}

/** Host digitado como apelido do ~/.ssh/config: completa endereço, usuário, porta e chave. O que foi preenchido no Volitt vale mais. */
export function withSshAlias(c: Connection, text?: string): Connection {
  const a = sshAlias(c.host ?? '', text)
  if (!a.host && !a.user && !a.port && !a.keyPath) return c
  const useKey = !!a.keyPath && !c.keyPath && c.auth !== 'password'
  return { ...c, host: a.host ?? c.host, user: c.user || a.user, port: c.port && c.port !== 22 ? c.port : a.port ?? c.port,
    ...(useKey ? { auth: 'key' as const, keyPath: a.keyPath } : {}) }
}

function sshConfig(conn: Connection): ConnectConfig {
  const c = withSshAlias(conn)
  const cfg: ConnectConfig = {
    host: c.host, port: c.port || 22, username: c.user, readyTimeout: 20000, keepaliveInterval: 15000,
    hostVerifier: (key: Buffer) => {
      const fp = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
      learnedFingerprints.set(c.id, fp)
      return !c.hostFingerprint || c.hostFingerprint === fp
    }
  }
  if (c.auth === 'password') cfg.password = decryptPassword(c.passwordEnc)
  else if (c.auth === 'agent') cfg.agent = isWin ? '\\\\.\\pipe\\openssh-ssh-agent' : process.env.SSH_AUTH_SOCK
  else if (c.keyPath) cfg.privateKey = readFileSync(c.keyPath.replace(/^~(?=[\\/])/, homedir()))
  return cfg
}

export function sshClient(c: Connection): Promise<Client> {
  const key = `${c.id}|${c.host}|${c.port}|${c.user}|${c.auth}|${c.keyPath}|${c.hostFingerprint}`
  const hit = pool.get(c.id)
  if (hit && (hit as any).key === key) return hit
  hit?.then((cl) => cl.end()).catch(() => {})
  const p = new Promise<Client>((res, rej) => {
    const cl = new Client()
    cl.on('ready', () => res(cl))
      .on('error', (e) => {
        pool.delete(c.id)
        const fp = learnedFingerprints.get(c.id)
        rej(c.hostFingerprint && fp && fp !== c.hostFingerprint
          ? new Error(t('A chave do servidor mudou (esperada {expected}, recebida {got}). Conexão recusada por segurança.', { expected: c.hostFingerprint, got: fp }))
          : e)
      })
      .on('close', () => { if (pool.get(c.id) === p) pool.delete(c.id) })
    try { cl.connect(sshConfig(c)) } catch (e) { rej(e) }
  })
  ;(p as any).key = key
  pool.set(c.id, p)
  return p
}

export function closeSsh(id: string) { pool.get(id)?.then((c) => c.end()).catch(() => {}); pool.delete(id) }

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const remoteDir = (p: string) => (p === '~' ? '"$HOME"' : p.startsWith('~/') ? `"$HOME"/${shq(p.slice(2))}` : shq(p))
const PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/bin:$HOME/.local/share/agy/bin:/usr/local/bin:$PATH"'

function remoteScript(cwd: string, body: string) {
  return `bash -lc ${shq(`${PATH_PREFIX}; echo __VOLITT_PID=$$; cd -- ${remoteDir(cwd || '~')} || { echo "Pasta não encontrada: ${cwd.replace(/["$`\\]/g, '')}" >&2; exit 97; }; ${body}`)}`
}

async function spawnSsh(c: Connection, command: string, args: string[], cwd: string, rawBody?: string): Promise<Proc> {
  const cl = await sshClient(c)
  const body = rawBody ?? `exec ${[command, ...args].map(shq).join(' ')}`
  const stream: ClientChannel = await new Promise((res, rej) => cl.exec(remoteScript(cwd, body), (e, s) => (e ? rej(e) : res(s))))
  let pid = ''
  const lines: ((l: string) => void)[] = [], errs: ((t: string) => void)[] = []
  const sp = lineSplitter((l) => {
    if (!pid && l.startsWith('__VOLITT_PID=')) { pid = l.slice(13).trim(); return }
    lines.forEach((f) => f(l))
  })
  stream.setEncoding('utf8').on('data', (d: string) => sp.push(d))
  stream.stderr.setEncoding('utf8').on('data', (d: string) => errs.forEach((f) => f(d)))
  const done = new Promise<number | null>((res) => stream.on('close', (code: number | null) => { sp.flush(); res(code ?? null) }))
  return {
    write: (s) => stream.write(s),
    end: () => stream.end(),
    kill: () => {
      if (/^\d+$/.test(pid)) cl.exec(`kill -TERM -- -${pid} 2>/dev/null || kill -TERM ${pid}`, (_e, s) => s?.resume())
      setTimeout(() => stream.close(), 1500)
    },
    onLine: (cb) => lines.push(cb),
    onStderr: (cb) => errs.push(cb),
    done
  }
}

// ---------- API comum ----------

/** ~ no começo do caminho local (seguido de / ou \) = pasta do usuário. */
export const localDir = (p: string) => p.replace(/^~(?=[\\/]|$)/, homedir())

export async function spawnProc(c: Connection, command: string, args: string[], cwd: string): Promise<Proc> {
  if (c.kind === 'ssh') return spawnSsh(c, command, args, cwd)
  cwd = localDir(cwd)
  const path = await resolveLocal(command)
  if (!path) throw Object.assign(new Error(t('"{cmd}" não foi encontrado neste computador.', { cmd: command })), { missing: true })
  if (cwd && !existsSync(cwd)) throw new Error(t('Pasta não encontrada: {path}', { path: cwd }))
  return spawnLocal(path, args, cwd || homedir())
}

/** Executa um comando de shell com tempo limite (testes do perfil, diagnóstico, git). */
/** onKill recebe a função que interrompe o comando (o Parar da Equipe usa no teste do projeto). */
export async function runShell(c: Connection, cwd: string, command: string, timeoutMs: number, onOutput?: (t: string) => void, full = false, onKill?: (kill: () => void) => void): Promise<CmdResult> {
  const t0 = Date.now()
  let proc: Proc
  if (c.kind === 'ssh') proc = await spawnSsh(c, '', [], cwd, command)
  else {
    const dir = !cwd ? homedir() : localDir(cwd)
    if (!existsSync(dir)) return { code: -1, stdout: '', stderr: t('Pasta não encontrada: {path}', { path: dir }), timedOut: false, durationMs: 0 }
    const child = spawn(command, { cwd: dir, shell: true, windowsHide: true })
    let out = '', err = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; onOutput?.(d) })
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; onOutput?.(d) })
    let timedOut = false
    // O shell abre o comando como filho: no Windows, só o taskkill /T derruba a árvore inteira.
    const killTree = () => { if (isWin && child.pid) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => child.kill()); else child.kill() }
    onKill?.(killTree)
    const timer = setTimeout(() => { timedOut = true; killTree() }, timeoutMs)
    const code = await new Promise<number | null>((res) => { child.on('error', (e) => { err += e.message; res(-1) }); child.on('close', res) })
    clearTimeout(timer)
    return { code, stdout: full ? out : tail(out), stderr: tail(err), timedOut, durationMs: Date.now() - t0 }
  }
  let out = '', err = '', timedOut = false
  proc.onLine((l) => { out += l + '\n'; onOutput?.(l + '\n') })
  proc.onStderr((t) => { err += t; onOutput?.(t) })
  proc.end()
  onKill?.(() => proc.kill())
  const timer = setTimeout(() => { timedOut = true; proc.kill() }, timeoutMs)
  const code = await proc.done
  clearTimeout(timer)
  return { code, stdout: full ? out : tail(out), stderr: tail(err), timedOut, durationMs: Date.now() - t0 }
}

const tail = (s: string, n = 20000) => (s.length > n ? '…\n' + s.slice(-n) : s)

/** Envia anexos para a VPS (pasta .volitt/anexos do projeto) e devolve os caminhos remotos. */
export async function uploadFiles(c: Connection, cwd: string, files: string[]): Promise<string[]> {
  if (c.kind !== 'ssh' || !files.length) return files
  const cl = await sshClient(c)
  await runShell(c, cwd, 'mkdir -p .volitt/anexos', 15000)
  const pwd = (await runShell(c, cwd, 'pwd', 15000)).stdout.trim()
  const sftp: any = await new Promise((res, rej) => cl.sftp((e, s) => (e ? rej(e) : res(s))))
  const out: string[] = []
  for (const f of files) {
    const dest = `${pwd}/.volitt/anexos/${Date.now()}-${basename(f).replace(/[^\w.\-]/g, '_')}`
    await new Promise<void>((res, rej) => sftp.fastPut(f, dest, (e: Error) => (e ? rej(e) : res())))
    out.push(dest)
  }
  sftp.end()
  return out
}

// ---------- Login das CLIs ----------

/** Comando de login de cada integração; as demais abrem a própria CLI, que pede o login. */
const LOGIN_ARGS: Partial<Record<AgentDef['kind'], string[]>> = { claude: ['auth', 'login', '--claudeai'], codex: ['login'] }

/** Abre uma janela de terminal com o login da CLI (local ou na VPS por SSH). O login fica com a CLI. */
export const openLoginTerminal = (c: Connection, a: AgentDef) => openTerminal(c, a, LOGIN_ARGS[a.kind] ?? [], '~', 'entrar')

/** Argumentos para retomar uma sessão na tela interativa da própria CLI. */
export function resumeArgs(kind: AgentDef['kind'], command: string, sessionId?: string): string[] {
  if (!sessionId) return []
  if (kind === 'claude' || kind === 'gemini') return ['--resume', sessionId]
  if (kind === 'codex') return ['resume', sessionId]
  if (/(^|[\\/])agy(\.exe)?$/i.test(command)) return ['--conversation', sessionId]
  return []
}

/** Abre uma janela de terminal rodando a CLI (local ou na VPS por SSH), na pasta indicada. */
export async function openTerminal(c: Connection, a: AgentDef, args: string[], cwd: string, what: string): Promise<void> {
  if (!isWin) throw new Error(t('Disponível só no Windows.'))
  // Tudo aqui entra numa linha do cmd: só aceitamos caracteres seguros.
  if (args.some((x) => !/^[\w.:@=/-]+$/.test(x))) throw new Error(t('Argumento inválido.'))
  let line: string, dir = homedir()
  if (c.kind === 'ssh') {
    if (!/^[\w.\/~-]+$/.test(a.command)) throw new Error(t('Comando do agente inválido para SSH.'))
    if (!/^[\w.:-]+$/.test(c.host ?? '') || !/^[\w.-]*$/.test(c.user ?? '')) throw new Error(t('Host ou usuário SSH inválido.'))
    if (c.keyPath?.includes('"')) throw new Error(t('Caminho da chave inválido.'))
    if (!/^[\w.\/~ -]*$/.test(cwd)) throw new Error(t('Pasta inválida.'))
    const key = c.auth === 'key' && c.keyPath ? ` -i "${c.keyPath.replace(/^~(?=[\\/])/, homedir())}"` : ''
    const cd = cwd && cwd !== '~' ? `cd ${cwd.replace(/ /g, '\\ ')} && ` : ''
    line = `ssh -t${c.port && c.port !== 22 ? ` -p ${Number(c.port)}` : ''}${key} ${c.user ? c.user + '@' : ''}${c.host} "bash -lc '${cd}${[a.command, ...args].join(' ')}'"`
  } else {
    const path = await resolveLocal(a.command)
    if (!path) throw new Error(t('"{cmd}" não foi encontrado neste computador.', { cmd: a.command }))
    line = `"${path}"${args.length ? ' ' + args.join(' ') : ''}`
    const d = cwd ? localDir(cwd) : homedir()
    if (existsSync(d)) dir = d
  }
  const title = `Volitt - ${what} - ${a.name.replace(/["^&|<>%]/g, '')}`
  // cmd /k ""exe" args": o cmd tira o primeiro e o último aspas e mantém o caminho entre aspas.
  spawn('cmd.exe', ['/c', 'start', `"${title}"`, 'cmd', '/k', `"${line}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', cwd: dir }).unref()
}

/** Roda um subcomando de gerenciamento da CLI (mcp, plugin…) e devolve a saída. Argumentos vão separados, sem shell. */
export async function runCli(c: Connection, a: AgentDef, args: string[], timeoutMs = 60000): Promise<CmdResult> {
  if (c.kind === 'ssh') return runShell(c, '~', [a.command, ...args].map(shq).join(' '), timeoutMs, undefined, true)
  const t0 = Date.now()
  const path = await resolveLocal(a.command)
  if (!path) return { code: 127, stdout: '', stderr: t('"{cmd}" não foi encontrado.', { cmd: a.command }), timedOut: false, durationMs: 0 }
  return new Promise((res) => {
    let child: ChildProcessWithoutNullStreams
    try { child = spawnFile(path, args, { cwd: homedir(), windowsHide: true }) } catch (e: any) { return res({ code: -1, stdout: '', stderr: String(e?.message ?? e), timedOut: false, durationMs: Date.now() - t0 }) }
    let out = '', err = '', timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d })
    child.on('error', (e) => { clearTimeout(timer); res({ code: -1, stdout: out, stderr: err + e.message, timedOut, durationMs: Date.now() - t0 }) })
    child.on('close', (code) => { clearTimeout(timer); res({ code, stdout: out, stderr: err, timedOut, durationMs: Date.now() - t0 }) })
    child.stdin.end()
  })
}

// ---------- Título da conversa ----------

// Título e resumo saem no idioma da interface.
const TITLE_PROMPT = () => getLang() === 'en'
  ? 'You name conversations. Reply with only a short title in English (2 to 6 words) that sums up the subject. No quotes, no final period, no explanations.'
  : 'Você dá títulos a conversas. Responda só com um título curto em português (2 a 6 palavras) que resuma o assunto. Sem aspas, sem ponto final, sem explicações.'

const SUMMARY_PROMPT = () => getLang() === 'en'
  ? 'You summarize conversations for a project memory. In English, in up to 5 short lines, state the subject, the decisions made, what was done and what is still pending. Only facts useful to continue the work; no introduction.'
  : 'Você resume conversas para a memória de um projeto. Em português, em até 5 linhas curtas, diga o assunto, as decisões tomadas, o que foi feito e o que ficou pendente. Só fatos úteis para continuar o trabalho; sem introdução.'

/** Roda um CLI uma vez e devolve o stdout (ou null em falha/tempo esgotado). */
function runOnce(path: string, args: string[], stdin: string | null, timeoutMs = 60000): Promise<string | null> {
  return new Promise((res) => {
    let child: ChildProcessWithoutNullStreams
    try { child = spawnFile(path, args, { cwd: tmpdir(), windowsHide: true }) } catch { return res(null) }
    let out = ""
    const timer = setTimeout(() => { child.kill(); res(null) }, timeoutMs)
    child.stdout.setEncoding("utf8").on("data", (d) => { out += d })
    child.on("error", () => { clearTimeout(timer); res(null) })
    child.on("close", (code) => { clearTimeout(timer); res(code === 0 ? out : null) })
    child.stdin.on("error", () => {})
    child.stdin.end(stdin ?? "")
  })
}

/** Pergunta única ao modelo mais leve, com esforço baixo, da primeira CLI disponível (Claude, Codex, Antigravity, Gemini). Sem sessão salva quando a CLI permite. */
async function askCheap(system: string, text: string, max: number): Promise<string | null> {
  const body = text.slice(-8000)
  const both = `${system}\n\n${body}`
  const tries: [string, (p: string) => Promise<string | null>][] = [
    ['claude', (p) => runOnce(p, ['-p', '--model', 'haiku', '--effort', 'low', '--no-session-persistence', '--output-format', 'text', '--system-prompt', system], body)],
    ['codex', async (p) => {
      const outFile = join(tmpdir(), `volitt-${Date.now()}.txt`)
      const ok = await runOnce(p, ['exec', '--ephemeral', '--skip-git-repo-check', '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort="low"', '-c', 'sandbox_mode="read-only"', '-o', outFile, '-'], both)
      try { return ok === null ? null : readFileSync(outFile, 'utf8') } catch { return null } finally { try { unlinkSync(outFile) } catch { /* já removido */ } }
    }],
    ['agy', (p) => runOnce(p, ['-p', both, '--model', 'gemini-4-hydrogen-low', '--output-format', 'text'], null)],
    // gemini costuma ser .cmd (shell): o texto vai pela entrada padrão, não como argumento.
    ['gemini', (p) => runOnce(p, ['-m', 'gemini-2.5-flash', '-p', 'Siga as instruções da entrada.'], both)]
  ]
  for (const [cmd, run] of tries) {
    if (process.env.VOLITT_CHEAP && process.env.VOLITT_CHEAP !== cmd) continue // só para testar cada CLI isoladamente
    const path = await resolveLocal(cmd)
    if (!path) continue
    const t = (await run(path))?.trim()
    if (t) return t.slice(0, max)
  }
  return null
}

/** Título curto (2 a 6 palavras). */
export async function makeTitle(text: string): Promise<string | null> {
  const t = await askCheap(TITLE_PROMPT(), text, 400)
  return t?.split('\n')[0]?.replace(/^["'“”*#\s]+|["'“”*.\s]+$/g, '').slice(0, 60) || null
}

/** Resumo de uma conversa para a memória do projeto. */
export const makeSummary = (text: string) => askCheap(SUMMARY_PROMPT(), text, 900)

const SUGGEST_PROMPT = 'Você escolhe modelo e esforço para os dois agentes de programação de um projeto. Pese custo e dificuldade: trabalho simples e repetitivo pede modelo rápido e esforço baixo; arquitetura, bugs difíceis ou código grande pedem modelo forte e esforço alto. O coordenador revisa e planeja; o outro implementa. Use só ids que aparecem nas listas (effort vazio se o modelo não tiver esforço). Responda só com JSON, sem texto fora dele: {"a":{"model":"id","effort":"id"},"b":{"model":"id","effort":"id"},"porque":"uma frase curta em português"}'

/** Sugestão de modelo/esforço para um projeto (lê a pasta local, se houver, para sentir o tamanho e o tipo). */
export async function suggestSetup(text: string, path?: string): Promise<string | null> {
  let folder = ''
  try {
    if (path && existsSync(path)) {
      const names = readdirSync(path).filter((n) => !n.startsWith('.')).slice(0, 60)
      const readme = names.find((n) => /^readme/i.test(n))
      folder = `\n\nArquivos na raiz: ${names.join(', ')}` + (readme ? `\n\nInício do ${readme}:\n${readFileSync(join(path, readme), 'utf8').slice(0, 1500)}` : '')
    }
  } catch { /* pasta ilegível: sugere só pelo texto */ }
  return askCheap(SUGGEST_PROMPT, text + folder, 1200)
}
