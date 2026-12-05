import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { t } from '../shared/i18n.ts'

/** Pasta de skills de cada CLI (uma subpasta com SKILL.md por skill). */
export function skillsDir(flavor: string): string | null {
  if (flavor === 'claude') return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills')
  if (flavor === 'codex') return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills')
  if (flavor === 'agy') return join(homedir(), '.gemini', 'config', 'skills')
  return null
}

/** Nome e descrição do cabeçalho (frontmatter) do SKILL.md; aceita descrição em bloco (| ou >). */
export function parseSkillMd(text: string): { name?: string; description?: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return {}
  const lines = m[1].split(/\r?\n/), out: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^(name|description):\s*(.*)$/)
    if (!kv) continue
    let v = kv[2].trim()
    if (/^[|>][-+]?$/.test(v)) { const body: string[] = []; while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1])) body.push(lines[++i].trim()); v = body.filter(Boolean).join(' ') }
    out[kv[1]] = v.replace(/^["']|["']$/g, '')
  }
  return out
}

export function listSkills(flavor: string) {
  const dir = skillsDir(flavor)
  if (!dir || !existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'SKILL.md'))).map((d) => {
    const meta = parseSkillMd(readFileSync(join(dir, d.name, 'SKILL.md'), 'utf8'))
    return { id: d.name, name: meta.name || d.name, description: meta.description }
  })
}

/** Copia a pasta escolhida (precisa ter SKILL.md) para a pasta de skills da CLI. */
export function addSkill(flavor: string, src: string): { ok: boolean; error?: string } {
  const dir = skillsDir(flavor)
  if (!dir) return { ok: false, error: t('Esta CLI não tem pasta de skills.') }
  if (!existsSync(join(src, 'SKILL.md'))) return { ok: false, error: t('A pasta precisa ter um SKILL.md.') }
  const dest = join(dir, basename(src))
  if (existsSync(dest)) return { ok: false, error: t('Já existe uma skill "{name}".', { name: basename(src) }) }
  mkdirSync(dir, { recursive: true })
  cpSync(src, dest, { recursive: true })
  return { ok: true }
}

/** Caminho de uma skill instalada, só se estiver dentro da pasta de skills (nada de "..\"). */
export function skillPath(flavor: string, id: string): string | null {
  const dir = skillsDir(flavor)
  if (!dir) return null
  const p = resolve(dir, id)
  return p.startsWith(resolve(dir) + sep) && existsSync(join(p, 'SKILL.md')) ? p : null
}
