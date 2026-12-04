import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Fim de um arquivo (o registro mais recente fica no final; os arquivos do Codex passam de 1 GB). */
function tail(file: string, bytes = 512 * 1024) {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    return buf.toString('utf8')
  } finally { closeSync(fd) }
}

/** Arquivo de sessão do Codex pelo id, procurando dos dias mais recentes para trás. */
function codexRollout(id: string) {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')
  if (!existsSync(root)) return null
  const desc = (d: string) => readdirSync(d).filter((x) => /^\d+$/.test(x)).sort().reverse()
  let seen = 0
  for (const y of desc(root)) for (const m of desc(join(root, y))) for (const d of desc(join(root, y, m))) {
    const dir = join(root, y, m, d)
    const f = readdirSync(dir).find((x) => x.endsWith(`${id}.jsonl`))
    if (f) return join(dir, f)
    if (++seen > 60) return null // shortcut: só os últimos ~2 meses; sessões mais antigas ficam sem medidor
  }
  return null
}

/** Quanto a sessão do Codex ocupa da janela de contexto, pelo último registro de tokens. */
export function codexContext(id: string): { context: number; contextWindow: number } | null {
  if (!/^[\w-]+$/.test(id)) return null
  const f = codexRollout(id)
  if (!f) return null
  const lines = tail(f).split('\n').reverse()
  for (const l of lines) {
    if (!l.includes('"token_count"')) continue
    try {
      const info = JSON.parse(l).payload?.info ?? JSON.parse(l).info
      const used = info?.last_token_usage?.total_tokens, win = info?.model_context_window
      if (used && win) return { context: used, contextWindow: win }
    } catch { /* linha cortada no começo do trecho */ }
  }
  return null
}
