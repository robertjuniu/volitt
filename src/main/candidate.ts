// Candidato da tarefa (E2 · T07–T09), no processo principal.
// Git só por argumentos (execFile, sem shell), na raiz canônica do repositório. Nada é gravado no índice, no
// histórico nem no banco de objetos: leitura sem trava opcional e hash-object sem -w.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, readlinkSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Attribution, Candidate, ChangedFile, FileEntry, Snapshot } from '../shared/candidate'
import { statLines } from '../shared/candidate'

export const CANDIDATE_LIMITS = {
  /** Arquivos diferentes da base: acima disso a lista fica incompleta. */
  maxFiles: 1000,
  /** Bytes lidos para os digests numa captura. */
  maxBytes: 512 * 1024 * 1024,
  /** Diff para a revisora. */
  diffChars: 60_000,
  /** Conteúdo de cada arquivo novo no diff. */
  newFileChars: 8_000,
  timeoutMs: 30_000
}
export type CandidateLimits = typeof CANDIDATE_LIMITS

interface GitResult { code: number; out: Buffer; err: string }
type Git = (args: string[], input?: string) => Promise<GitResult>

/** git -C <pasta> <args>, sem shell. Caminhos literais (nada de glob em nome de arquivo) e sem trava opcional. */
export function gitIn(dir: string, timeoutMs = CANDIDATE_LIMITS.timeoutMs): Git {
  return (args, input) => new Promise((done) => {
    const child = execFile('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], {
      encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs, windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' }
    }, (e: any, out, err) => done({
      code: e ? (typeof e.code === 'number' ? e.code : -1) : 0,
      out: (out as unknown as Buffer) ?? Buffer.alloc(0),
      err: String(err ?? '') + (e && typeof e.code !== 'number' ? ` ${e.message ?? e.code}` : '')
    }))
    child.stdin?.end(input ?? '')
  })
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const text = (r: GitResult) => r.out.toString('utf8').trim()
const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
const real = (p: string) => { try { return realpathSync.native(p) } catch { return null } }

/** Digest do conteúdo na pasta (lido em blocos), tamanho e se é binário (byte nulo no começo, como o git). */
function readFileDigest(abs: string, budget: { left: number }): { sha?: string; size?: number; binary?: boolean; skip?: string } {
  let st
  try { st = lstatSync(abs) } catch { return {} }
  if (st.isSymbolicLink()) { const target = readlinkSync(abs); return { sha: sha256(`link:${target}`), size: target.length } }
  if (st.isDirectory()) return { skip: 'submódulo ou pasta no lugar de arquivo' }
  if (st.size > budget.left) return { skip: 'limite de leitura' }
  const h = createHash('sha256'), buf = Buffer.alloc(1024 * 1024)
  let fd: number | undefined, pos = 0, binary = false
  try {
    fd = openSync(abs, 'r')
    for (let n; (n = readSync(fd, buf, 0, buf.length, pos)) > 0; pos += n) {
      if (pos === 0) binary = buf.subarray(0, Math.min(n, 8000)).includes(0)
      h.update(buf.subarray(0, n))
    }
  } catch (e: any) { return { skip: String(e?.code ?? e) } } finally { if (fd !== undefined) closeSync(fd) }
  budget.left -= pos
  return { sha: h.digest('hex'), size: pos, binary }
}

interface ScanEntry extends FileEntry { status: 'A' | 'M' | 'D' | '?'; src?: string }
interface Scan { entries: Map<string, ScanEntry>; complete: boolean; detail?: string; error?: string }

/** `diff --raw -z`: ":modo modo src dst STATUS\0caminho\0". */
export function parseRaw(out: Buffer): { status: string; src: string; dstMode: string; path: string }[] {
  const parts = out.toString('utf8').split('\0')
  const rows = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^\n/, '')
    if (!meta.startsWith(':')) break
    const [, dstMode, src, , status] = meta.slice(1).split(' ')
    rows.push({ status: status[0], src, dstMode, path: parts[i + 1] })
  }
  return rows
}

/** O que está diferente da base na pasta: rastreados (diff contra a base) e novos não ignorados. */
async function scan(git: Git, root: string, base: string, limits: CandidateLimits): Promise<Scan> {
  const raw = await git(['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, '--'])
  if (raw.code !== 0) return { entries: new Map(), complete: false, error: 'git_error', detail: raw.err.trim().slice(0, 300) }
  const others = await git(['ls-files', '--others', '--exclude-standard', '-z'])
  if (others.code !== 0) return { entries: new Map(), complete: false, error: 'git_error', detail: others.err.trim().slice(0, 300) }
  const list: { path: string; status: ScanEntry['status']; src?: string; dstMode?: string }[] = [
    ...parseRaw(raw.out).map((r) => ({ path: r.path, status: (r.status === 'A' ? 'A' : r.status === 'D' ? 'D' : 'M') as ScanEntry['status'], src: r.src, dstMode: r.dstMode })),
    ...others.out.toString('utf8').split('\0').filter(Boolean).map((path) => ({ path, status: '?' as const }))
  ]
  const entries = new Map<string, ScanEntry>()
  let complete = true, detail: string | undefined
  if (list.length > limits.maxFiles) { complete = false; detail = `mais de ${limits.maxFiles} arquivos diferentes da base (${list.length})` }
  const budget = { left: limits.maxBytes }
  for (const f of list.slice(0, limits.maxFiles)) {
    if (f.dstMode === '160000') { complete = false; detail ??= `submódulo alterado: ${f.path}`; continue }
    const d = f.status === 'D' ? {} : readFileDigest(join(root, f.path), budget)
    if (d.skip) { complete = false; detail ??= `${f.path}: ${d.skip}` }
    entries.set(f.path, { path: f.path, status: d.sha || f.status === 'D' ? f.status : 'D', src: f.src, sha: d.sha, size: d.size, binary: d.binary || undefined })
  }
  return { entries, complete, detail }
}

const failSnap = (error: Snapshot['error'], detail?: string): Snapshot => ({ v: 1, ok: false, error, detail, head: null, dirty: [], complete: false, at: Date.now() })

/** Foto da pasta antes do despacho. Pasta fora de um repositório: ok=false, error=not_git. */
export async function captureSnapshot(cwd: string, limits: CandidateLimits = CANDIDATE_LIMITS): Promise<Snapshot> {
  const dir = typeof cwd === 'string' ? real(cwd) : null
  if (!dir) return failSnap('not_found')
  const top = await gitIn(dir, limits.timeoutMs)(['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return failSnap(/not a git repository/i.test(top.err) ? 'not_git' : 'git_error', top.err.trim().slice(0, 300))
  const root = real(text(top))
  if (!root) return failSnap('git_error', 'raiz do repositório inacessível')
  const git = gitIn(root, limits.timeoutMs)
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const headId = head.code === 0 ? text(head) : null
  const base = headId ?? text(await git(['hash-object', '-t', 'tree', '--stdin'], ''))
  if (!base) return failSnap('git_error', 'base indisponível')
  const branch = text(await git(['symbolic-ref', '-q', '--short', 'HEAD'])) || undefined
  const idx = await git(['ls-files', '-s', '-z'])
  const s = await scan(git, root, base, limits)
  if (s.error) return { ...failSnap('git_error', s.detail), root }
  return { v: 1, ok: true, root, head: headId, base, branch, index: sha256(idx.out), complete: s.complete, detail: s.detail,
    dirty: [...s.entries.values()].map(({ path, sha, size, binary }) => ({ path, sha, size, binary })), at: Date.now() }
}

/** Digest do candidato: caminho → conteúdo (ou marca de apagado/restaurado), em ordem. */
export function candidateDigest(files: Pick<ChangedFile, 'path' | 'sha' | 'status'>[]): string {
  const lines = files.map((f) => `${f.path}\t${f.status === 'deleted' ? '-' : f.status === 'restored' ? '=' : f.sha ?? '?'}`).sort()
  return sha256(lines.join('\n'))
}

const failCand = (error: Candidate['error'], detail?: string): Candidate => ({
  v: 1, ok: false, error, detail, complete: false, attribution: 'none', files: [], preexisting: 0, head: null, headMoved: false,
  indexChanged: false, digest: '', at: Date.now(), stat: '', diff: '', diffTruncated: false
})

/**
 * O que a tarefa mudou desde a foto `base`: inclui commits feitos durante a tarefa (diff contra o commit da base),
 * separa mudanças que já existiam (intocadas: fora; mexidas: sobreposição) e identifica renomes pelo conteúdo.
 */
export async function captureCandidate(base: Snapshot, limits: CandidateLimits = CANDIDATE_LIMITS, o: { diff?: boolean } = {}): Promise<Candidate> {
  if (!base || base.v !== 1 || !base.ok || typeof base.root !== 'string' || typeof base.base !== 'string' || !Array.isArray(base.dirty)) return failCand('base_invalid')
  const root = real(base.root)
  if (!root) return failCand('not_found')
  const git = gitIn(root, limits.timeoutMs)
  const top = await git(['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return failCand(/not a git repository/i.test(top.err) ? 'not_git' : 'git_error', top.err.trim().slice(0, 300))
  const nowRoot = real(text(top))
  if (!nowRoot || !samePath(nowRoot, root) || !samePath(root, base.root)) return failCand('base_invalid', 'a pasta não é mais o mesmo repositório')

  // HEAD: igual, descendente (commits durante a tarefa) ou fora da linha da base (concorrente).
  const head = await git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const headId = head.code === 0 ? text(head) : null
  const headMoved = headId !== base.head
  let concurrent = false, commits: number | undefined
  if (headMoved && headId) {
    if (base.head) {
      const anc = await git(['merge-base', '--is-ancestor', base.head, headId])
      if (anc.code === 0) commits = Number(text(await git(['rev-list', '--count', `${base.head}..${headId}`]))) || undefined
      else concurrent = true
    } else commits = Number(text(await git(['rev-list', '--count', headId]))) || undefined
  } else if (headMoved) concurrent = true // havia commit e agora não há
  const idx = await git(['ls-files', '-s', '-z'])

  const s = await scan(git, root, base.base, limits)
  if (s.error) return failCand('git_error', s.detail)

  // Preexistência: intocada fica fora; mexida (ou desfeita) é sobreposição.
  const before = new Map(base.dirty.map((f) => [f.path, f]))
  const files: ChangedFile[] = []
  let preexisting = 0
  for (const path of new Set([...before.keys(), ...s.entries.keys()])) {
    const b = before.get(path), n = s.entries.get(path)
    if (b && n && b.sha === n.sha) { preexisting++; continue }
    if (!n) { files.push({ path, status: 'restored', overlap: true }); continue }
    files.push({ path, status: n.status === 'D' ? 'deleted' : n.status === 'M' ? 'modified' : 'added', sha: n.sha, size: n.size, binary: n.binary, overlap: b ? true : undefined })
  }

  // Renome: arquivo apagado cujo blob na base é igual ao de um arquivo novo (hash-object sem -w não grava nada).
  const deleted = files.filter((f) => f.status === 'deleted' && !f.overlap)
  const added = files.filter((f) => f.status === 'added' && !f.overlap && !f.path.includes('\n'))
  if (deleted.length && added.length) {
    const ids = await git(['hash-object', '--stdin-paths'], added.map((f) => f.path).join('\n') + '\n')
    const blob = ids.code === 0 ? ids.out.toString('utf8').split('\n').map((l) => l.trim()) : []
    const srcOf = new Map(deleted.map((f) => [f.path, s.entries.get(f.path)?.src]))
    const used = new Set<string>()
    added.forEach((f, k) => {
      const from = deleted.find((d) => !used.has(d.path) && blob[k] && srcOf.get(d.path) === blob[k])
      if (!from) return
      used.add(from.path)
      f.status = 'renamed'; f.from = from.path
      files.splice(files.indexOf(from), 1)
    })
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const overlap = files.some((f) => f.overlap)
  // POST-006: a foto de antes incompleta deixa o candidato incompleto. O que ficou fora dela (inclusive um arquivo
  // apagado depois) não dá para comparar, então "nada na lista" não quer dizer "nada mudou". Marca à parte da lista atual.
  const baseGap = base.complete === true ? undefined : (base.detail || 'foto incompleta')
  const complete = s.complete && baseGap === undefined
  const attribution: Attribution = !complete ? 'none' : concurrent ? 'concurrent' : overlap ? 'overlap' : 'ok'
  // Só o digest (conferir o vínculo do teste): o texto do diff não é montado.
  const diff = o.diff === false ? { text: '', truncated: false, omitted: [] as string[] } : await candidateDiff(git, root, base.base, files, limits)
  const diffOmitted = diff.truncated || diff.omitted.length ? { files: diff.omitted, cut: diff.truncated } : undefined
  return {
    v: 1, ok: true, complete, detail: s.detail, attribution, files, preexisting, head: headId, headMoved, commits,
    indexChanged: !!base.index && sha256(idx.out) !== base.index, digest: candidateDigest(files), at: Date.now(),
    stat: statLines(files), diff: diff.text, diffTruncated: diff.truncated,
    ...(baseGap !== undefined ? { baseGap } : {}), ...(diffOmitted ? { diffOmitted } : {})
  }
}

/**
 * Diff do candidato para a revisora: só os caminhos da tarefa (a preexistência intocada fica fora), arquivos novos inline.
 * POST-006: devolve também o que não foi mostrado (omitted: conteúdo cortado ou não lido; truncated: corte do diff inteiro).
 */
async function candidateDiff(git: Git, root: string, base: string, files: ChangedFile[], limits: CandidateLimits) {
  let out = ''
  let truncated = false
  const omitted: string[] = []
  const add = (chunk: string) => {
    if (truncated) return
    if (out.length + chunk.length > limits.diffChars) { out += chunk.slice(0, Math.max(0, limits.diffChars - out.length)); truncated = true; return }
    out += chunk
  }
  const tracked = files.filter((f) => f.status !== 'renamed' && f.status !== 'added').map((f) => f.path)
  // Arquivos novos no índice (git add) também aparecem no diff contra a base; os não rastreados vêm do disco.
  const indexed = new Set<string>()
  for (let i = 0; i < tracked.length && !truncated; i += 100) {
    const r = await git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', base, '--', ...tracked.slice(i, i + 100)])
    if (r.code === 0) add(r.out.toString('utf8'))
    else omitted.push(...tracked.slice(i, i + 100))
  }
  const fresh = files.filter((f) => f.status === 'added')
  for (let i = 0; i < fresh.length && !truncated; i += 100) {
    const r = await git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', base, '--', ...fresh.slice(i, i + 100).map((f) => f.path)])
    if (r.code === 0 && r.out.length) { add(r.out.toString('utf8')); for (const m of r.out.toString('utf8').matchAll(/^\+\+\+ b\/(.+)$/gm)) indexed.add(m[1]) }
  }
  for (const f of files) {
    if (truncated) break
    if (f.status === 'renamed') { add(`renomeado: ${f.from} → ${f.path} (mesmo conteúdo)\n`); continue }
    if (f.status !== 'added' || indexed.has(f.path)) continue
    if (f.binary) { add(`arquivo novo (binário): ${f.path}, ${f.size ?? '?'} bytes, sha256 ${f.sha}\n`); continue }
    let body = ''
    try {
      const fd = openSync(join(root, f.path), 'r'), buf = Buffer.alloc(limits.newFileChars)
      try { body = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8') } finally { closeSync(fd) }
    } catch { body = '(não deu para ler)'; omitted.push(f.path) }
    const cut = (f.size ?? 0) > limits.newFileChars
    if (cut) omitted.push(f.path)
    add(`arquivo novo: ${f.path}\n${body.replace(/\r?\n$/, '').split('\n').map((l) => `+${l}`).join('\n')}${cut ? '\n(… arquivo cortado)' : ''}\n`)
  }
  if (truncated) out += `\n(… diff cortado em ${limits.diffChars} caracteres)`
  return { text: out, truncated, omitted: [...new Set(omitted)] }
}
