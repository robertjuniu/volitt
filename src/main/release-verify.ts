// Cadeia de distribuição Windows (E7 · T28). O instalador sozinho não representa a atualização: o Squirrel baixa o
// .nupkg listado no RELEASES e instala o Volitt.exe que está dentro dele. Aqui ficam as conferências que o pipeline e o
// app instalado fazem antes de confiar num artefato:
// - RELEASES ↔ pacotes: SHA-1 e tamanho de cada .nupkg batem com a linha que o anuncia;
// - o executável de dentro do pacote completo e o instalador têm assinatura Authenticode válida, da identidade esperada;
// - no app instalado, a versão baixada só é oferecida se a assinatura do executável novo for da mesma identidade do atual.
// Sem rede e sem dependência nova: zip lido aqui, assinatura pelo Get-AuthenticodeSignature do próprio Windows.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'

// ---------- RELEASES ----------

export interface ReleaseEntry { sha1: string; file: string; size: number }

/** Lê o RELEASES do Squirrel: uma linha por pacote, "SHA1 arquivo tamanho". */
export function parseReleases(text: string): { entries: ReleaseEntry[]; problems: string[] } {
  const entries: ReleaseEntry[] = [], problems: string[] = []
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    const m = /^([0-9A-Fa-f]{40})\s+(\S+\.nupkg)\s+(\d+)$/.exec(line)
    if (!m) { problems.push(`RELEASES, linha ${i + 1}: formato inesperado`); return }
    if (basename(m[2]) !== m[2] || m[2].includes('..')) { problems.push(`RELEASES, linha ${i + 1}: o pacote precisa estar na mesma pasta`); return }
    entries.push({ sha1: m[1].toUpperCase(), file: m[2], size: Number(m[3]) })
  })
  if (!entries.length && !problems.length) problems.push('RELEASES vazio')
  return { entries, problems }
}

// ---------- Zip (o .nupkg é um zip) ----------

export interface ZipEntry { name: string; method: number; crc: number; compSize: number; size: number; offset: number }

/** Diretório central do zip. Sem zip64 (pacote acima de 4 GB não é esperado aqui). */
export function zipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('não é um zip (fim do diretório central ausente)')
  const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip64 não suportado')
  const out: ZipEntry[] = []
  let p = cdOffset
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('diretório central corrompido')
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32)
    out.push({
      name: buf.toString('utf8', p + 46, p + 46 + nameLen), method: buf.readUInt16LE(p + 10), crc: buf.readUInt32LE(p + 16),
      compSize: buf.readUInt32LE(p + 20), size: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42)
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

/** Conteúdo de uma entrada, com o CRC conferido. */
export function zipRead(buf: Buffer, e: ZipEntry): Buffer {
  const p = e.offset
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new Error(`${e.name}: cabeçalho local corrompido`)
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28)
  const raw = buf.subarray(start, start + e.compSize)
  const data = e.method === 0 ? Buffer.from(raw) : e.method === 8 ? inflateRawSync(raw) : null
  if (!data) throw new Error(`${e.name}: compressão ${e.method} não suportada`)
  if (data.length !== e.size || (crc32(data) >>> 0) !== e.crc) throw new Error(`${e.name}: conteúdo não confere com o CRC do zip`)
  return data
}

/** Escreve um zip simples (sem compressão). Só para ensaio e testes; o pacote de verdade é do electron-builder. */
export function zipWrite(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), crc = crc32(f.data) >>> 0
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(f.data.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(f.data.length, 20); ch.writeUInt32LE(f.data.length, 24)
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42)
    locals.push(lh, name, f.data); central.push(ch, name)
    offset += 30 + name.length + f.data.length
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

// ---------- Assinatura Authenticode ----------

export interface Signature {
  status: 'valid' | 'unsigned' | 'invalid' | 'unknown'
  /** Sujeito do certificado de quem assinou (CN=..., O=...). */
  subject: string | null
  thumbprint: string | null
  /** Status do Windows (Valid, NotSigned, HashMismatch, NotTrusted...) ou o motivo de não ter conferido. */
  detail: string | null
  /**
   * Só com status 'unknown': a leitura falhou por algo que pode passar (PowerShell lento, travado ou com saída
   * ilegível), e vale tentar de novo. Fora do Windows ou sem o arquivo, não adianta.
   */
  transient?: boolean
}

// POST-014: o módulo vem do próprio Windows PowerShell ($PSHOME), por caminho, e o erro do cmdlet volta na saída.
const PS_SIG = [
  `$ErrorActionPreference = 'Stop'`,
  `try {`,
  `  Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1')`,
  `  $s = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $env:VOLITT_SIG_FILE`,
  `  [pscustomobject]@{ Status = [string]$s.Status; Subject = $s.SignerCertificate.Subject; Thumbprint = $s.SignerCertificate.Thumbprint } | ConvertTo-Json -Compress`,
  `} catch { [pscustomobject]@{ Error = [string]$_.Exception.Message } | ConvertTo-Json -Compress }`
].join('\n')

/**
 * POST-014: Windows PowerShell do sistema, por caminho absoluto, com o caminho de módulos dele. O PSModulePath herdado
 * (de um PowerShell 7, por exemplo) pode pôr à frente um módulo de outra edição, que não carrega no 5.1.
 */
export function verifierProcess(env: NodeJS.ProcessEnv = process.env, file = '') {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? 'C:\\Windows'
  const home = join(root, 'System32', 'WindowsPowerShell', 'v1.0')
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !['PSMODULEPATH', 'VOLITT_SIG_FILE'].includes(k.toUpperCase())))
  return { exe: join(home, 'powershell.exe'), env: { ...clean, PSModulePath: join(home, 'Modules'), VOLITT_SIG_FILE: file } }
}

/** Lê a saída do Get-AuthenticodeSignature. */
export function readSignature(json: string): Signature {
  let j: any
  try { j = JSON.parse(json) } catch { return { status: 'unknown', subject: null, thumbprint: null, detail: 'saída ilegível', transient: true } }
  // Erro do cmdlet (módulo que não carrega, caminho recusado): o motivo vai junto; ler de novo não muda nada.
  if (typeof j?.Error === 'string') return { status: 'unknown', subject: null, thumbprint: null, detail: `verificador indisponível: ${j.Error.trim().slice(0, 300)}`, transient: false }
  const st = String(j?.Status ?? '')
  const status: Signature['status'] = st === 'Valid' ? 'valid' : st === 'NotSigned' ? 'unsigned' : st ? 'invalid' : 'unknown'
  return { status, subject: typeof j?.Subject === 'string' && j.Subject ? j.Subject : null, thumbprint: typeof j?.Thumbprint === 'string' ? j.Thumbprint : null, detail: st || null,
    ...(status === 'unknown' ? { transient: true } : {}) }
}

/**
 * Assinatura de um arquivo, pelo PowerShell do Windows. O caminho vai por variável de ambiente, nunca no comando.
 * `o.powershell` só existe para o teste do verificador ausente.
 */
export function authenticode(file: string, platform = process.platform, o: { powershell?: string } = {}): Promise<Signature> {
  if (platform !== 'win32') return Promise.resolve({ status: 'unknown', subject: null, thumbprint: null, detail: 'só no Windows' })
  if (!existsSync(file)) return Promise.resolve({ status: 'unknown', subject: null, thumbprint: null, detail: 'arquivo ausente' })
  const v = verifierProcess(process.env, file)
  const exe = o.powershell ?? v.exe
  if (!existsSync(exe)) return Promise.resolve({ status: 'unknown', subject: null, thumbprint: null, detail: `verificador indisponível: ${exe} não existe`, transient: false })
  return new Promise((res) => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', PS_SIG], {
    env: v.env, windowsHide: true, timeout: 60_000, maxBuffer: 1 << 20
  }, (err: any, out, errOut) => {
    if (String(out).trim()) return res(readSignature(String(out).trim()))
    // Sem saída: tempo esgotado pode passar; o resto vem com a primeira linha do erro.
    const why = String(errOut ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean)
    res(err?.killed ? { status: 'unknown', subject: null, thumbprint: null, detail: 'não deu para conferir: o verificador não respondeu a tempo', transient: true }
      : { status: 'unknown', subject: null, thumbprint: null, detail: why ? `verificador indisponível: ${why.slice(0, 300)}` : 'não deu para conferir', transient: !why })
  }))
}

/** Pausa antes da segunda leitura de uma assinatura que não deu para conferir. */
export const SIG_RETRY_MS = 10_000

/**
 * Lê a assinatura e, se a leitura falhou por algo que pode passar (máquina ocupada, PowerShell lento), lê mais uma vez
 * depois de uma pausa, antes de alguém decidir por "não deu para conferir". Uma assinatura lida, válida ou não, não é
 * lida de novo: a segunda leitura só troca a dúvida por uma resposta.
 */
export async function signatureWithRetry(read: () => Promise<Signature>, pauseMs = SIG_RETRY_MS,
  sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<Signature & { attempts: 1 | 2 }> {
  const first = await read()
  if (first.status !== 'unknown' || !first.transient) return { ...first, attempts: 1 }
  await sleep(pauseMs)
  return { ...(await read()), attempts: 2 }
}

/** Identidade de quem assinou: o nome comum (CN) e a organização (O) do sujeito. */
export function identityOf(subject: string | null): string | null {
  if (!subject) return null
  const field = (k: string) => new RegExp(`(?:^|,\\s*)${k}=("([^"]*)"|[^,]*)`).exec(subject)
  const cn = field('CN'), o = field('O')
  const v = (m: RegExpExecArray | null) => (m ? (m[2] ?? m[1]).trim() : '')
  return [v(cn), v(o)].filter(Boolean).join(' · ') || subject.trim()
}
const sameIdentity = (a: string | null, b: string | null) => !!a && !!b && identityOf(a) === identityOf(b)
const matchesExpected = (subject: string | null, expected: string) => !!subject && (identityOf(subject) ?? '').split(' · ').concat(identityOf(subject) ?? '').includes(expected.trim())

// ---------- Verificação de uma release (pipeline) ----------

export type Channel = 'estavel' | 'ensaio'
export interface PackageCheck { file: string; kind: 'full' | 'delta'; sha1: boolean; size: boolean; version: string | null; exe: Signature | null }
export interface ReleaseReport {
  channel: Channel
  version: string | null
  setup: { file: string; signature: Signature } | null
  packages: PackageCheck[]
  problems: string[]
  warnings: string[]
  ok: boolean
}
export interface VerifyOptions {
  channel: Channel
  /** Identidade esperada (CN ou organização do certificado). Obrigatória no canal estável. */
  expect?: string
  /** Versão esperada do pacote (a do package.json). */
  version?: string
  exeName?: string
  sig?: (file: string) => Promise<Signature>
}

/** Versão como o Squirrel grava no pacote: o pré-lançamento perde os pontos (0.1.6-ensaio.1 → 0.1.6-ensaio1). */
export const squirrelVersion = (v: string) => v.replace(/^(\d+\.\d+\.\d+)-(.+)$/, (_m, core: string, pre: string) => `${core}-${pre.replace(/\./g, '')}`)

export async function verifyRelease(dir: string, o: VerifyOptions): Promise<ReleaseReport> {
  const sig = o.sig ?? ((f: string) => authenticode(f))
  const exeName = o.exeName ?? 'Volitt.exe'
  const problems: string[] = [], warnings: string[] = []
  const report: ReleaseReport = { channel: o.channel, version: null, setup: null, packages: [], problems, warnings, ok: false }
  if (o.channel === 'estavel' && !o.expect) problems.push('canal estável sem identidade esperada para a assinatura')

  /** Regras da assinatura: inválida nunca passa; no estável, ausente também não; identidade esperada quando informada. */
  const judge = (what: string, s: Signature) => {
    if (s.status === 'invalid') problems.push(`${what}: assinatura inválida (${s.detail})`)
    else if (s.status === 'unknown') problems.push(`${what}: assinatura não conferida (${s.detail})`)
    else if (s.status === 'unsigned') (o.channel === 'estavel' ? problems : warnings).push(`${what}: sem assinatura`)
    else if (o.expect && !matchesExpected(s.subject, o.expect)) problems.push(`${what}: assinado por "${identityOf(s.subject)}", esperado "${o.expect}"`)
  }

  const relFile = join(dir, 'RELEASES')
  if (!existsSync(relFile)) problems.push('RELEASES ausente')
  else {
    const rel = parseReleases(readFileSync(relFile, 'utf8'))
    problems.push(...rel.problems)
    const listed = new Set(rel.entries.map((e) => e.file))
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.nupkg'))) if (!listed.has(f)) problems.push(`${f}: pacote fora do RELEASES`)
    const work = mkdtempSync(join(tmpdir(), 'volitt-release-'))
    try {
      for (const e of rel.entries) {
        const file = join(dir, e.file)
        const kind: PackageCheck['kind'] = /-delta\.nupkg$/i.test(e.file) ? 'delta' : 'full'
        const pc: PackageCheck = { file: e.file, kind, sha1: false, size: false, version: null, exe: null }
        report.packages.push(pc)
        if (!existsSync(file)) { problems.push(`${e.file}: listado no RELEASES e ausente`); continue }
        const buf = readFileSync(file)
        pc.size = buf.length === e.size
        pc.sha1 = createHash('sha1').update(buf).digest('hex').toUpperCase() === e.sha1
        if (!pc.size) problems.push(`${e.file}: tamanho diferente do RELEASES`)
        if (!pc.sha1) problems.push(`${e.file}: SHA-1 diferente do RELEASES`)
        let entries: ZipEntry[]
        try { entries = zipEntries(buf) } catch (err: any) { problems.push(`${e.file}: ${err.message}`); continue }
        const nuspec = entries.find((x) => x.name.endsWith('.nuspec') && !x.name.includes('/'))
        if (nuspec) pc.version = /<version>\s*([^<\s]+)\s*<\/version>/.exec(zipRead(buf, nuspec).toString('utf8'))?.[1] ?? null
        if (!pc.version) problems.push(`${e.file}: versão do pacote ausente`)
        else if (o.version && pc.version !== squirrelVersion(o.version)) problems.push(`${e.file}: versão ${pc.version}, esperada ${squirrelVersion(o.version)}`)
        if (kind === 'delta') continue
        const exe = entries.find((x) => x.name.toLowerCase() === `lib/net45/${exeName.toLowerCase()}`)
        if (!exe) { problems.push(`${e.file}: ${exeName} ausente do pacote`); continue }
        const out = join(work, `${basename(e.file, '.nupkg')}-${exeName}`)
        try { writeFileSync(out, zipRead(buf, exe)) } catch (err: any) { problems.push(`${e.file}: ${err.message}`); continue }
        pc.exe = await sig(out)
        judge(`${exeName} dentro de ${e.file} (é o que a atualização instala)`, pc.exe)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    const full = report.packages.filter((p) => p.kind === 'full')
    if (!full.length) problems.push('nenhum pacote completo no RELEASES')
    report.version = full[full.length - 1]?.version ?? null
  }
  const setups = existsSync(dir) ? readdirSync(dir).filter((f) => /setup.*\.exe$/i.test(f)) : []
  if (setups.length !== 1) problems.push(setups.length ? `mais de um instalador: ${setups.join(', ')}` : 'instalador ausente')
  else {
    report.setup = { file: setups[0], signature: await sig(join(dir, setups[0])) }
    judge(`instalador ${setups[0]}`, report.setup.signature)
  }
  report.ok = !problems.length
  return report
}

// ---------- Atualização no app instalado ----------

export type TrustDecision = { ok: true; note: string | null } | { ok: false; reason: 'unsigned' | 'invalid' | 'identity' | 'unknown'; detail: string }

/**
 * A versão nova pode ser oferecida? App assinado só aceita versão assinada pela mesma identidade. App sem assinatura
 * (desenvolvimento ou canal de ensaio) aceita versão sem assinatura, com aviso; assinatura quebrada nunca passa.
 */
export function updateTrust(current: Signature, next: Signature): TrustDecision {
  if (next.status === 'invalid') return { ok: false, reason: 'invalid', detail: `a assinatura da versão nova não confere (${next.detail})` }
  if (next.status === 'unknown' || current.status === 'unknown' || current.status === 'invalid')
    return { ok: false, reason: 'unknown', detail: `não deu para conferir a assinatura (${(next.status === 'unknown' ? next : current).detail})` }
  if (current.status === 'valid') {
    if (next.status === 'unsigned') return { ok: false, reason: 'unsigned', detail: 'a versão instalada é assinada e a nova não' }
    if (!sameIdentity(current.subject, next.subject)) return { ok: false, reason: 'identity', detail: `assinada por "${identityOf(next.subject)}", e a instalada por "${identityOf(current.subject)}"` }
    return { ok: true, note: null }
  }
  return { ok: true, note: next.status === 'valid' ? `a versão nova é assinada por "${identityOf(next.subject)}"` : 'sem assinatura (canal de ensaio)' }
}

/** Compara versões x.y.z[-pre] (pré-lançamento vem antes da versão final). */
export function compareVersions(a: string, b: string): number {
  const p = (v: string) => { const [core, pre] = v.split('-', 2); return { n: core.split('.').map((x) => Number(x) || 0), pre: pre ?? null } }
  const x = p(a), y = p(b)
  for (let i = 0; i < 3; i++) if ((x.n[i] ?? 0) !== (y.n[i] ?? 0)) return (x.n[i] ?? 0) - (y.n[i] ?? 0)
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}

/**
 * Instalação Squirrel: <raiz>\app-<versão>\Volitt.exe e <raiz>\Update.exe. Depois de baixar, o Squirrel já deixou a
 * versão nova em outra pasta app-<versão>; é o executável dela que a próxima abertura usa.
 */
export function pendingApp(execPath: string): { root: string; running: string; next: string | null; exe: string | null } {
  const { root, running, newer } = siblings(execPath)
  const next = newer[0] ? join(root, newer[0].dir) : null
  return { root, running, next, exe: next ? join(next, basename(execPath)) : null }
}

/**
 * A versão anterior que o Squirrel mantém ao lado (a mais nova entre as mais antigas). Na abertura, a versão em uso é
 * conferida contra ela: cobre o caso em que o app fechou antes de terminar a conferência da atualização baixada.
 */
export function previousApp(execPath: string): { version: string; exe: string } | null {
  const { root, older } = siblings(execPath)
  const prev = older[0]
  return prev && existsSync(join(root, prev.dir, basename(execPath))) ? { version: prev.version, exe: join(root, prev.dir, basename(execPath)) } : null
}

function siblings(execPath: string) {
  const running = basename(dirname(execPath)), root = dirname(dirname(execPath))
  const cur = /^app-(.+)$/.exec(running)?.[1]
  const none = { root, running, newer: [] as { dir: string; version: string }[], older: [] as { dir: string; version: string }[] }
  if (!cur || !existsSync(join(root, 'Update.exe'))) return none
  const all = readdirSync(root).map((d) => /^app-(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(d)).filter((m): m is RegExpExecArray => !!m)
    .filter((m) => m[0] !== running && statSync(join(root, m[0])).isDirectory()).map((m) => ({ dir: m[0], version: m[1] }))
  return {
    root, running,
    newer: all.filter((x) => compareVersions(x.version, cur) > 0).sort((a, b) => compareVersions(b.version, a.version)),
    older: all.filter((x) => compareVersions(x.version, cur) < 0).sort((a, b) => compareVersions(b.version, a.version))
  }
}

/**
 * Versão recusada: a pasta sai do padrão app-<versão> (o Squirrel deixa de escolhê-la) e fica guardada ao lado, para
 * conferência. Nada é apagado.
 */
export function quarantineApp(dir: string, now = Date.now()): string | null {
  const name = basename(dir)
  if (!/^app-\d/.test(name)) return null
  const to = join(dirname(dir), `recusada-${name}-${now}`)
  try { renameSync(dir, to); return to } catch { return null }
}
