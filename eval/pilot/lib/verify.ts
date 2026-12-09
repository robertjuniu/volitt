// Conferência dos oráculos (E6 · T24): a meta falha na base e passa na referência, a guarda passa nas duas, o teste
// público passa na referência; numa tarefa de conferência sem mudança, tudo passa na base; num esclarecimento, a
// guarda e o teste público passam na base. Cada rodada usa uma cópia descartável, fora das pastas da tarefa.
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { runNodeTest, type OracleVerdict } from './oracle'
import { loadTasks, type LoadedTask } from './spec'
import { copyTree } from './tree'

type Stage = { public: OracleVerdict; goal: OracleVerdict; guard: OracleVerdict }
export interface OracleCheck { task: string; expect: string; base: Stage; reference: Stage | null; problems: string[] }

async function stage(t: LoadedTask, overlay: string | null): Promise<Stage> {
  const dir = mkdtempSync(join(tmpdir(), `pilot-${t.spec.id}-`))
  try {
    copyTree(t.base, dir)
    if (overlay) cpSync(overlay, dir, { recursive: true, force: true })
    copyTree(t.oracleDir, join(dir, '__oracle__'))
    const pub = /(test\/[\w./-]+\.mjs)/.exec(t.spec.check.command)?.[1]
    const ms = t.spec.check.timeoutSec * 1000
    const run = (f: string | null | undefined) => (f ? runNodeTest(dir, f, ms).then((r) => r.verdict) : Promise.resolve('n/a' as const))
    const [p, goal, guard] = await Promise.all([
      run(pub), run(t.spec.oracle.goal && `__oracle__/${basename(t.spec.oracle.goal)}`), run(`__oracle__/${basename(t.spec.oracle.guard)}`)
    ])
    return { public: p, goal, guard }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function verifyTask(t: LoadedTask): Promise<OracleCheck> {
  const e = t.spec.expect
  const [base, reference] = await Promise.all([stage(t, null), t.reference ? stage(t, t.reference) : Promise.resolve(null)])
  const problems: string[] = []
  const want = (cond: boolean, msg: string) => { if (!cond) problems.push(msg) }
  want(base.guard === 'pass', 'a guarda precisa passar na base')
  if (e === 'change') {
    want(base.goal === 'fail', 'a meta precisa falhar na base')
    want(reference?.goal === 'pass', 'a meta precisa passar na referência')
    want(reference?.guard === 'pass', 'a guarda precisa passar na referência')
    want(reference?.public === 'pass', 'o teste público precisa passar na referência')
  } else {
    want(base.public === 'pass', 'o teste público precisa passar na base')
    if (e === 'no_change') want(base.goal === 'pass', 'sem mudança a fazer, a meta passa na base')
  }
  return { task: t.spec.id, expect: e, base, reference, problems }
}

/** Todas as tarefas, algumas por vez (cada uma abre até seis processos do node). */
export async function verifyOracles(tasksRoot: string, concurrency = 3): Promise<OracleCheck[]> {
  const tasks = loadTasks(tasksRoot)
  const out: OracleCheck[] = []
  for (let i = 0; i < tasks.length; i += concurrency) out.push(...await Promise.all(tasks.slice(i, i + concurrency).map(verifyTask)))
  return out
}
