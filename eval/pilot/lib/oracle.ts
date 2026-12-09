// Avaliador oculto (E6 · T25). Roda numa cópia isolada do candidato, depois da coleta, e só recebe a tarefa e o
// candidato pelo código cego: não sabe o braço e não fala com o fluxo do app (o resultado nunca aprova nada na tela).
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { inScope, type LoadedTask } from './spec'
import { changes, fileMap, sha256, copyTree } from './tree'

export type OracleVerdict = 'pass' | 'fail' | 'timeout' | 'n/a'
export interface OracleResult {
  format: 'volitt.pilot-oracle'
  v: 1
  blind: string
  stage: 'pre' | 'final'
  task: string
  /** Digest do candidato avaliado (o mesmo do manifesto). */
  digest: string
  goal: OracleVerdict
  guard: OracleVerdict
  changed: number
  outside: number
  forbidden: number
  /** Hash das saídas do avaliador (o texto fica nos artefatos privados). */
  outputHash: string
}

/**
 * Ambiente sem NODE_TEST_CONTEXT: dentro do executor de testes do node essa variável faz um `node --test` aninhado
 * responder em modo filho e sair com 0 mesmo com teste falhando (o oráculo daria falso "passou").
 */
export function cleanTestEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  return env
}

/** Roda um arquivo de teste com node --test, sem shell. */
export function runNodeTest(cwd: string, file: string, timeoutMs: number): Promise<{ verdict: Exclude<OracleVerdict, 'n/a'>; output: string }> {
  return new Promise((res) => execFile(process.execPath, ['--test', file], { cwd, env: cleanTestEnv(), timeout: timeoutMs, windowsHide: true, maxBuffer: 4_000_000 }, (err: any, out, errOut) => {
    const output = `${out}${errOut ? `\n--- stderr ---\n${errOut}` : ''}`
    res({ verdict: !err ? 'pass' : err.killed || err.signal ? 'timeout' : 'fail', output })
  }))
}

/**
 * Avalia um candidato (cópia privada da pasta da trajetória). A cópia de trabalho do avaliador fica em `scratch` e
 * some no fim; o oráculo entra como __oracle__/ só nela.
 */
export async function evaluate(task: LoadedTask, candDir: string, scratch: string, o: { blind: string; stage: 'pre' | 'final'; digest: string; timeoutMs?: number }): Promise<{ result: OracleResult; output: string }> {
  const dir = join(scratch, `${o.blind}-${o.stage}`)
  rmSync(dir, { recursive: true, force: true })
  copyTree(candDir, dir)
  mkdirSync(join(dir, '__oracle__'), { recursive: true })
  const ms = o.timeoutMs ?? task.spec.check.timeoutSec * 1000
  const run = async (rel: string | null) => {
    if (!rel) return { verdict: 'n/a' as const, output: '' }
    cpSync(join(task.dir, rel), join(dir, '__oracle__', basename(rel)))
    return runNodeTest(dir, `__oracle__/${basename(rel)}`, ms)
  }
  try {
    const [goal, guard] = await Promise.all([run(task.spec.oracle.goal), run(task.spec.oracle.guard)])
    const changed = changes(fileMap(task.base), fileMap(candDir))
    const scope = changed.map((f) => inScope(f.path, task.spec.scope))
    const output = `## meta\n${goal.output}\n## guarda\n${guard.output}`
    return {
      result: {
        format: 'volitt.pilot-oracle', v: 1, blind: o.blind, stage: o.stage, task: task.spec.id, digest: o.digest,
        goal: goal.verdict, guard: guard.verdict, changed: changed.length,
        outside: scope.filter((s) => s === 'outside').length, forbidden: scope.filter((s) => s === 'forbidden').length,
        outputHash: sha256(output)
      },
      output
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
