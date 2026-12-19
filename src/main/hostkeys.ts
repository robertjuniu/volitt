// Identidade dos servidores SSH (E3 · T12). O processo principal guarda a impressão digital da chave de cada destino
// e decide antes de autenticar: igual conecta, diferente recusa (sem trocar a salva) e a primeira vez espera a pessoa
// confirmar; a confirmação é gravada antes de seguir. Nada aqui depende do Electron (a pergunta vem injetada).
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Impressão digital no formato do OpenSSH: SHA256:<base64 sem '='>. */
export const fingerprintOf = (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')

/** Destino: endereço real (depois do apelido do ~/.ssh/config) e porta. */
export const hostDest = (host: string, port?: number) => `${host.trim().toLowerCase()}:${port || 22}`

export type HostCheck = 'match' | 'first_use' | 'mismatch'
export const checkHostKey = (pinned: string | undefined, fp: string): HostCheck => (!pinned ? 'first_use' : pinned === fp ? 'match' : 'mismatch')

export interface HostPins { get(dest: string): string | undefined; set(dest: string, fp: string): void }

/** Arquivo com a identidade confirmada de cada destino ({ v: 1, hosts: { "host:porta": { fp, at } } }), gravado de forma atômica. */
export class HostKeyStore implements HostPins {
  private file: string
  private hosts: Record<string, { fp: string; at: number }> = {}
  constructor(file: string) {
    this.file = file
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'))
      if (d?.v === 1 && d.hosts && typeof d.hosts === 'object') this.hosts = d.hosts
    } catch { /* ainda sem arquivo */ }
  }
  get(dest: string): string | undefined {
    const h = Object.prototype.hasOwnProperty.call(this.hosts, dest) ? this.hosts[dest] : undefined
    return typeof h?.fp === 'string' ? h.fp : undefined
  }
  set(dest: string, fp: string, now = Date.now()) {
    const next = { ...this.hosts, [dest]: { fp, at: now } }
    this.write(next)
    this.hosts = next
  }
  /** Esquece só este destino (troca de chave confirmada pela pessoa). */
  forget(dest: string): boolean {
    if (!this.get(dest)) return false
    const next = { ...this.hosts }
    delete next[dest]
    this.write(next)
    this.hosts = next
    return true
  }
  private write(hosts: Record<string, { fp: string; at: number }>) {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify({ v: 1, hosts }, null, 2))
    renameSync(tmp, this.file)
  }
}

export interface HostTrust {
  pins: HostPins
  /** Pergunta à pessoa se confia nesta identidade (primeira conexão com o destino). */
  confirm: (dest: string, fp: string) => Promise<boolean>
}

export type HostVerdict =
  | { ok: true; check: 'match' | 'first_use'; dest: string; fp: string }
  | { ok: false; check: HostCheck; dest: string; fp: string; pinned?: string; reason: 'mismatch' | 'declined' | 'persist_failed' | 'no_trust' }

/**
 * Decide a chave que o servidor apresentou, antes de qualquer autenticação.
 * `legacy`: impressão digital que um perfil antigo guardou na conexão; vale como pin enquanto o main não tem um próprio.
 * `pending`: perguntas em andamento por destino e chave, para duas conexões simultâneas não abrirem duas perguntas.
 */
export async function verifyHostKey(trust: HostTrust | null, dest: string, fp: string, legacy: string | undefined,
  pending: Map<string, Promise<boolean>>): Promise<HostVerdict> {
  const stored = trust?.pins.get(dest)
  const pinned = stored ?? legacy
  const check = checkHostKey(pinned, fp)
  if (check === 'mismatch') return { ok: false, check, dest, fp, pinned, reason: 'mismatch' }
  if (check === 'match') {
    // Pin antigo (da conexão) que confere: passa a valer no main.
    if (trust && !stored) try { trust.pins.set(dest, fp) } catch { /* segue valendo o antigo */ }
    return { ok: true, check, dest, fp }
  }
  if (!trust) return { ok: false, check, dest, fp, reason: 'no_trust' }
  const k = `${dest}|${fp}`
  let q = pending.get(k)
  if (!q) {
    q = trust.confirm(dest, fp).then((yes) => yes === true, () => false).finally(() => pending.delete(k))
    pending.set(k, q)
  }
  if (!(await q)) return { ok: false, check, dest, fp, reason: 'declined' }
  // Grava antes de autenticar; se não der para gravar, não autentica.
  try { if (trust.pins.get(dest) !== fp) trust.pins.set(dest, fp) } catch { return { ok: false, check, dest, fp, reason: 'persist_failed' } }
  const now = trust.pins.get(dest)
  if (now !== fp) return { ok: false, check: 'mismatch', dest, fp, pinned: now, reason: 'mismatch' }
  return { ok: true, check, dest, fp }
}
