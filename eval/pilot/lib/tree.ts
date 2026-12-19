// Pasta da trajetória: foto por conteúdo, mudanças contra a base, digest do candidato (o mesmo do app) e diff textual.
// O ensaio não cria commit: a pasta é uma cópia limpa da base, e a base é a própria tarefa.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { candidateDigest } from '../../../src/main/candidate'
import type { ChangedFile } from '../../../src/shared/candidate'
import { listFiles } from './spec'

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

/** Caminho → SHA-256 do conteúdo. */
export function fileMap(dir: string): Map<string, string> {
  return new Map(listFiles(dir).map((f) => [f, sha256(readFileSync(join(dir, f)))]))
}

/** O que mudou desde a base, em ordem de caminho (renome aparece como apagado + novo). */
export function changes(base: Map<string, string>, now: Map<string, string>): ChangedFile[] {
  const out: ChangedFile[] = []
  for (const path of [...new Set([...base.keys(), ...now.keys()])].sort()) {
    const a = base.get(path), b = now.get(path)
    if (a === b) continue
    out.push(b === undefined ? { path, status: 'deleted' } : { path, status: a === undefined ? 'added' : 'modified', sha: b })
  }
  return out
}

/** Digest do candidato com a regra do app (src/main/candidate.ts). */
export const digestOf = (files: ChangedFile[]) => candidateDigest(files)

/** Copia uma pasta inteira (sem .git e node_modules). */
export function copyTree(from: string, to: string) {
  mkdirSync(to, { recursive: true })
  for (const f of listFiles(from)) {
    mkdirSync(dirname(join(to, f)), { recursive: true })
    cpSync(join(from, f), join(to, f))
  }
}

/**
 * Diff textual da pasta contra a base, para a revisora: `git diff --no-index` só lê (não precisa de repositório nem
 * cria nada). As duas pastas ficam sob o mesmo pai; os prefixos viram a/ e b/ como num diff comum.
 */
export function diffText(baseDir: string, dir: string, timeoutMs = 20_000): Promise<string> {
  const parent = dirname(dir)
  if (dirname(baseDir) !== parent) throw new Error('base e pasta precisam do mesmo pai para o diff')
  const a = basename(baseDir), b = basename(dir)
  const args = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off', 'diff', '--no-index', '--no-color', '--no-ext-diff', '--', a, b]
  return new Promise((res, rej) => execFile('git', args, { cwd: parent, timeout: timeoutMs, windowsHide: true, maxBuffer: 8_000_000 }, (err: any, out) => {
    // Código 1 = há diferenças; outro erro é falha de verdade.
    if (err && err.code !== 1) return rej(new Error(`git diff --no-index falhou: ${String(err.message ?? err).slice(0, 300)}`))
    // Arquivo novo ou apagado aparece com a mesma pasta dos dois lados.
    let text = String(out)
    for (const [from, to] of [[`a/${a}/`, 'a/'], [`b/${b}/`, 'b/'], [`a/${b}/`, 'a/'], [`b/${a}/`, 'b/']]) text = text.split(from).join(to)
    res(text)
  }))
}
