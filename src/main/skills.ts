import { createHash, randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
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

// ---------- Instalar com prévia (E7 · T30) ----------
// Escolher a pasta não copia nada: primeiro a pessoa vê de onde vem, o que tem dentro e para onde vai. Cancelar não
// deixa rastro. Instalar copia só para os destinos marcados, e só se a pasta ainda for a mesma que foi mostrada.

export interface SkillPreview {
  token: string
  /** Pasta escolhida (origem). */
  source: string
  id: string; name: string; description?: string
  files: { rel: string; bytes: number }[]
  totalFiles: number; totalBytes: number
  /** Scripts e executáveis: a skill pode pedir ao agente que os rode. */
  scripts: string[]
  /** Impedimentos: sem SKILL.md, link simbólico, grande demais. Com algum, não instala. */
  problems: string[]
  destinations: { flavor: string; path: string | null; exists: boolean }[]
  /** Impressão digital do conteúdo mostrado (nomes, tamanhos e bytes). */
  digest: string
}

export const SKILL_LIMITS = { files: 500, bytes: 20 * 1024 * 1024, listed: 40 }
const SCRIPT = /\.(ps1|psm1|bat|cmd|exe|dll|sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|vbs|jar|msi)$/i

/** Percorre a pasta sem seguir links; conta, mede e resume o conteúdo. */
function walkSkill(src: string) {
  const files: { rel: string; bytes: number }[] = [], links: string[] = []
  const h = createHash('sha256')
  let bytes = 0, overflow = false
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name), rel = relative(src, p).split(sep).join('/')
      const st = lstatSync(p)
      if (st.isSymbolicLink()) { links.push(rel); continue }
      if (st.isDirectory()) { walk(p); continue }
      if (!st.isFile()) { links.push(rel); continue }
      if (files.length >= SKILL_LIMITS.files || bytes + st.size > SKILL_LIMITS.bytes) { overflow = true; continue }
      files.push({ rel, bytes: st.size }); bytes += st.size
      h.update(`${rel}\0${st.size}\0`).update(readFileSync(p))
    }
  }
  walk(src)
  return { files, links, bytes, overflow, digest: h.digest('hex') }
}

/** Monta a prévia da pasta escolhida. Não grava nada em lugar nenhum. */
export function inspectSkill(src: string, flavors: string[]): SkillPreview {
  const problems: string[] = []
  const id = basename(src)
  const hasMd = existsSync(join(src, 'SKILL.md'))
  if (!hasMd) problems.push(t('A pasta precisa ter um SKILL.md.'))
  const w = walkSkill(src)
  if (w.links.length) problems.push(t('A pasta tem atalhos ou links ({n}); copie os arquivos de verdade para dentro dela.', { n: w.links.length }))
  if (w.overflow) problems.push(t('A pasta passa do limite de {n} arquivos ou {mb} MB.', { n: SKILL_LIMITS.files, mb: SKILL_LIMITS.bytes / 1048576 }))
  const meta = hasMd ? parseSkillMd(readFileSync(join(src, 'SKILL.md'), 'utf8')) : {}
  const destinations = [...new Set(flavors)].map((flavor) => {
    const dir = skillsDir(flavor)
    return { flavor, path: dir ? join(dir, id) : null, exists: !!dir && existsSync(join(dir, id)) }
  })
  return {
    token: randomUUID(), source: src, id, name: meta.name || id, description: meta.description,
    files: w.files.slice(0, SKILL_LIMITS.listed), totalFiles: w.files.length, totalBytes: w.bytes,
    scripts: w.files.filter((f) => SCRIPT.test(f.rel)).map((f) => f.rel),
    problems, destinations, digest: w.digest
  }
}

/**
 * Instala o que a prévia mostrou, só nos destinos escolhidos. Recusa se a pasta mudou desde a prévia, se o destino já
 * tem uma skill com esse nome ou se a prévia tinha impedimento. Cada cópia vai para uma pasta temporária ao lado e só
 * assume o nome no fim: não fica skill pela metade.
 */
export function installSkill(p: SkillPreview, chosen: string[]): { ok: boolean; installed: string[]; errors: string[] } {
  const errors: string[] = [], installed: string[] = []
  if (p.problems.length) return { ok: false, installed, errors: p.problems }
  if (!existsSync(p.source) || walkSkill(p.source).digest !== p.digest) return { ok: false, installed, errors: [t('A pasta mudou depois da prévia. Escolha de novo para ver o conteúdo atual.')] }
  for (const flavor of [...new Set(chosen)]) {
    const d = p.destinations.find((x) => x.flavor === flavor)
    if (!d?.path) { errors.push(t('Esta CLI não tem pasta de skills.')); continue }
    if (existsSync(d.path)) { errors.push(t('Já existe uma skill "{name}".', { name: p.id })); continue }
    const tmp = `${d.path}.instalando-${p.token.slice(0, 8)}`
    try {
      mkdirSync(resolve(d.path, '..'), { recursive: true })
      cpSync(p.source, tmp, { recursive: true, verbatimSymlinks: true })
      renameSync(tmp, d.path)
      installed.push(flavor)
    } catch (e: any) {
      rmSync(tmp, { recursive: true, force: true }) // só a cópia temporária desta instalação
      errors.push(String(e?.message ?? e))
    }
  }
  return { ok: installed.length > 0, installed, errors }
}

/** Caminho de uma skill instalada, só se estiver dentro da pasta de skills (nada de "..\"). */
export function skillPath(flavor: string, id: string): string | null {
  const dir = skillsDir(flavor)
  if (!dir) return null
  const p = resolve(dir, id)
  return p.startsWith(resolve(dir) + sep) && existsSync(join(p, 'SKILL.md')) ? p : null
}
