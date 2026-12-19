// Anexos guardados pelo Volitt (E7 · T29): prints colados viram arquivos em <dados>/anexos. Eles só saem de lá por
// pedido explícito, depois de conferir que nenhuma conversa os usa, e vão para a Lixeira (recuperáveis):
// - em uso: algum lugar do histórico cita o caminho (mensagem, fila, tarefa, qualquer conversa, arquivada ou não);
//   o mesmo arquivo citado por várias conversas continua em uso enquanto restar uma;
// - recente: sem citação, mas com menos de um dia (pode estar num rascunho ainda não enviado);
// - sem registro: anterior ao início deste controle; o histórico antigo não guardava o anexo na mensagem, então o
//   Volitt não sabe se ele é usado e nunca o escolhe sozinho;
// - sem uso: nenhum dos casos acima. Só estes podem ir para a Lixeira, e só depois da confirmação.
// Arquivos fora de <dados>/anexos (os que a pessoa arrastou do próprio disco) nunca são tocados.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, normalize, sep } from 'node:path'

export type MediaState = 'em_uso' | 'recente' | 'sem_registro' | 'sem_uso'
export interface MediaFile { name: string; path: string; bytes: number; at: number; state: MediaState }
export interface MediaScan { dir: string; files: MediaFile[]; totals: Record<MediaState, { n: number; bytes: number }>; since: number }

export const GRACE_MS = 24 * 3600 * 1000
const key = (p: string) => normalize(p).replace(/[\\/]+$/, '').toLowerCase()

/** Todos os caminhos citados no histórico que ficam dentro da pasta de anexos. Percorre tudo: o formato pode crescer. */
export function referencedMedia(data: unknown, dir: string): Set<string> {
  const root = key(dir) + sep
  const out = new Set<string>()
  const seen = new Set<unknown>()
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      // Também acha o caminho no meio de um texto ("Arquivos anexados: - C:\...\anexos\123-print.png").
      const low = v.toLowerCase().replace(/\//g, sep)
      let i = low.indexOf(root)
      while (i >= 0) {
        const name = /^[^\s"'<>|*?\r\n\\/]+/.exec(v.slice(i + root.length))?.[0]
        if (name) out.add(key(join(dir, name)))
        i = low.indexOf(root, i + root.length)
      }
      return
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return
    seen.add(v)
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x)
  }
  walk(data)
  return out
}

/** Momento do arquivo: o prefixo que o Volitt põe no nome (ms), senão a data de modificação. */
const createdAt = (name: string, mtime: number) => {
  const n = Number(/^(\d{13})-/.exec(name)?.[1])
  return Number.isFinite(n) && n > 0 ? n : mtime
}

export function scanMedia(dir: string, data: unknown, o: { since: number; now?: number; graceMs?: number }): MediaScan {
  const now = o.now ?? Date.now(), grace = o.graceMs ?? GRACE_MS
  const totals = { em_uso: { n: 0, bytes: 0 }, recente: { n: 0, bytes: 0 }, sem_registro: { n: 0, bytes: 0 }, sem_uso: { n: 0, bytes: 0 } }
  const files: MediaFile[] = []
  if (existsSync(dir)) {
    const refs = referencedMedia(data, dir)
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      let st
      try { st = statSync(path) } catch { continue }
      if (!st.isFile()) continue
      const at = createdAt(name, st.mtimeMs)
      const state: MediaState = refs.has(key(path)) ? 'em_uso' : now - at < grace ? 'recente' : at < o.since ? 'sem_registro' : 'sem_uso'
      files.push({ name, path, bytes: st.size, at, state })
      totals[state].n++; totals[state].bytes += st.size
    }
  }
  return { dir, files, totals, since: o.since }
}

/**
 * Leva para a Lixeira só o que estava na lista confirmada e continua sem uso pelos dados mais recentes: o que passou a
 * ser usado entre a confirmação e agora fica.
 */
export async function cleanMedia(dir: string, latest: unknown, confirmed: string[], o: { since: number; now?: number; graceMs?: number },
  trash: (path: string) => Promise<void>): Promise<{ moved: string[]; kept: string[]; failed: string[] }> {
  const now = scanMedia(dir, latest, o)
  const still = new Set(now.files.filter((f) => f.state === 'sem_uso').map((f) => key(f.path)))
  const moved: string[] = [], kept: string[] = [], failed: string[] = []
  for (const p of confirmed) {
    if (!key(p).startsWith(key(dir) + sep) || !still.has(key(p))) { kept.push(p); continue }
    try { await trash(p); moved.push(p) } catch { failed.push(p) }
  }
  return { moved, kept, failed }
}

/** Desde quando os anexos ficam registrados na mensagem. Gravado na primeira abertura com este controle. */
export function mediaSince(file: string, now = Date.now()): number {
  try {
    const v = Number(JSON.parse(readFileSync(file, 'utf8')).since)
    if (Number.isFinite(v) && v > 0) return v
  } catch { /* primeira vez */ }
  try { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify({ since: now })) } catch { /* sem disco: trata tudo como sem registro */ return Infinity }
  return now
}
