// Uma escritora por pasta (E3 · T13). O processo principal reserva a pasta (e o que está dentro dela) para a execução
// que pode escrever; outra execução que também escreve, na mesma pasta ou numa pasta de dentro ou de fora dela, é
// recusada antes de começar. Leitura (modo só leitura da matriz) não reserva nada.
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Connection } from '../shared/types'

/**
 * Chave canônica da pasta. Local: caminho real (atalhos e junções resolvidos), com barras normais e, no Windows,
 * sem diferença de maiúsculas. SSH: a conexão e o caminho como o servidor recebe.
 */
export function folderKey(c: Pick<Connection, 'id' | 'kind'>, cwd: string,
  o: { platform?: string; real?: (p: string) => string } = {}): string {
  const platform = o.platform ?? process.platform
  if (c.kind === 'ssh') return `ssh:${c.id}:${cwd.trim().replace(/\/+$/, '') || '/'}`
  const real = o.real ?? ((p: string) => realpathSync.native(p))
  let p = resolve(cwd)
  try { p = real(p) } catch { /* pasta que ainda não existe: o caminho resolvido */ }
  p = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return `local:${platform === 'win32' ? p.toLowerCase() : p}`
}

/** a contém b, b contém a, ou são a mesma pasta (no limite de um separador). */
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')

export type WriterLock = { ok: true; release: () => void } | { ok: false; owner: string }

export class WriterLocks {
  private held = new Map<string, { owner: string; count: number }>()

  /** Reserva a pasta para `owner` (o painel que vai escrever). O mesmo painel pode reservar de novo. */
  acquire(key: string, owner: string): WriterLock {
    for (const [k, h] of this.held) if (overlaps(k, key) && h.owner !== owner) return { ok: false, owner: h.owner }
    const cur = this.held.get(key)
    this.held.set(key, { owner, count: (cur?.count ?? 0) + 1 })
    let done = false
    return {
      ok: true,
      release: () => {
        if (done) return
        done = true
        const h = this.held.get(key)
        if (!h) return
        if (h.count > 1) this.held.set(key, { ...h, count: h.count - 1 })
        else this.held.delete(key)
      }
    }
  }

  /** Quem escreve agora (para testes e diagnóstico). */
  holders(): string[] { return [...this.held.keys()] }
}
