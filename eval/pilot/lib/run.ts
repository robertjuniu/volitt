// Ensaio de ponta a ponta (E6 · T25), em três fases separadas:
// 1. coleta: plano sorteado, uma trajetória por vez, manifestos e índice com hashes (sem placar);
// 2. avaliação oculta: cada candidato pelo código cego, sem a chave de cegamento;
// 3. avaliação humana cega dos esclarecimentos (no ensaio, simulada e marcada como tal).
// O placar é a quarta fase, em score-run.ts, que só lê o que estas deixaram.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runTrajectory, assertSimulatedOnly, type Counter } from './executor'
import { evaluate, type OracleResult } from './oracle'
import { makePlan, type Arm, type Slot } from './schedule'
import { loadTasks, type LoadedTask } from './spec'
import { sha256 } from './tree'
import { norm, pathsOf, preregHash, type Paths } from './paths'
import type { AgentDef } from '../../../src/shared/types'

/** Impressão do ambiente: versão do app, commit, node, plataforma, CLI simulado, módulos do app usados e tarefas. */
export function envFingerprint(p: Paths, tasks: LoadedTask[]): { hash: string; facts: Record<string, string> } {
  let head = 'desconhecido', dirty = 'desconhecido'
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: p.root, windowsHide: true }).toString().trim()
    // Só lê: --no-optional-locks não deixa o git atualizar o índice.
    const st = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain', '-uno'], { cwd: p.root, windowsHide: true }).toString().trim()
    dirty = st ? `${st.split('\n').length} arquivo(s) rastreado(s) alterado(s)` : 'nenhuma'
  } catch { /* fora de um repositório */ }
  const mods = ['src/main/runner.ts', 'src/main/adapters.ts', 'src/main/exec.ts', 'src/main/checks.ts', 'src/shared/acceptance.ts', 'src/shared/review-package.ts', 'src/shared/review-access.ts']
  const facts: Record<string, string> = {
    app: JSON.parse(readFileSync(join(p.root, 'package.json'), 'utf8')).version, commit: head, local: dirty, node: process.version, platform: process.platform,
    cli: sha256(norm(p.fakeCli)), modules: sha256(mods.map((m) => `${m}\t${sha256(norm(join(p.root, m)))}`).join('\n')),
    tasks: sha256(tasks.map((t) => `${t.spec.id}\t${t.hash}`).join('\n'))
  }
  return { hash: sha256(JSON.stringify(facts)), facts }
}

export interface CollectOptions {
  root: string
  out: string
  /** Teto por trajetória usado no ensaio (o nominal pré-registrado é 20 min; o ensaio encurta e registra os dois). */
  ceilingMs?: number
  /**
   * Teto por tarefa, por cima de ceilingMs (o mesmo nos três braços, e o manifesto guarda o usado). Deixa a tarefa feita
   * para estourar o teto com um teto curto, sem apertar as outras: o resultado do ensaio não depende da velocidade da máquina.
   */
  ceilingMsByTask?: Record<string, number>
  /** Atraso da escritora "slow" (para exercitar o estouro do teto). */
  slowMs?: number
  /** Só estas tarefas (testes); o sorteio é o do plano inteiro, para os códigos não mudarem. */
  only?: string[]
  log?: (line: string) => void
}

/**
 * Coleta. O teste público roda pelo executor do app, que herda o ambiente deste processo: durante a coleta,
 * NODE_TEST_CONTEXT sai do ambiente (ver cleanTestEnv) e volta no fim.
 */
export async function collect(o: CollectOptions) {
  const saved = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  try {
    return await collectClean(o)
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved
  }
}

async function collectClean(o: CollectOptions) {
  const p = pathsOf(o.root)
  const preText = readFileSync(p.prereg, 'utf8')
  const prereg = JSON.parse(preText)
  const pre = preregHash(preText)
  const agent: AgentDef = { id: 'sim', name: 'CLI simulado', kind: 'codex', command: process.execPath, args: [p.fakeCli] }
  assertSimulatedOnly(agent, p.fakeCli, prereg.budget.realCalls)
  const tasks = loadTasks(p.tasks)
  const byId = new Map(tasks.map((t) => [t.spec.id, t]))
  const plan = makePlan(tasks.map((t) => ({ id: t.spec.id, class: t.spec.class })), prereg.randomization.seed, prereg.randomization.blocks)
  const slots = plan.slots.filter((s) => !o.only || o.only.includes(s.task))
  // Coleta interrompida também não recomeça na mesma pasta: a original fica como está, para a análise de faltantes.
  if (existsSync(join(o.out, 'plan.json'))) throw new Error(`${o.out}: coleta já existe; outra coleta vai em outra pasta`)
  const dirs = { work: join(o.out, 'work'), private: join(o.out, 'private'), sim: join(o.out, 'sim'), manifests: join(o.out, 'manifests') }
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
  const runId = `R${Date.now().toString(36)}`
  const scen = JSON.parse(readFileSync(p.scenarios, 'utf8'))
  // Plano sem o braço; a chave de cegamento fica num arquivo à parte.
  writeFileSync(join(o.out, 'prereg.json'), preText)
  writeFileSync(join(o.out, 'plan.json'), JSON.stringify({ format: 'volitt.pilot-plan', v: 1, runId, prereg: pre, seed: plan.seed, slots: slots.map(({ seq, block, task, blind }) => ({ seq, block, task, blind })) }, null, 1))
  writeFileSync(join(o.out, 'key.json'), JSON.stringify({ format: 'volitt.pilot-key', v: 1, runId, arms: Object.fromEntries(slots.map((s) => [s.blind, { arm: s.arm, order: s.order }])) }, null, 1))

  const ceilingMs = o.ceilingMs ?? prereg.ceilings.trajectoryMinutes * 60_000
  const counter: Counter = { used: 0, max: prereg.ceilings.collectionCalls }
  const blocks: { block: number; env: string; drift: boolean; facts: Record<string, string> }[] = []
  for (const b of [...new Set(slots.map((s) => s.block))]) {
    const env = envFingerprint(p, tasks)
    for (const slot of slots.filter((s) => s.block === b)) {
      const task = byId.get(slot.task)!
      o.log?.(`${String(slot.seq).padStart(2)} · bloco ${slot.block} · ${slot.blind} · ${slot.task}`)
      await runTrajectory({
        task, slot, runId, prereg: pre, env: env.hash, ceilingMs: o.ceilingMsByTask?.[slot.task] ?? ceilingMs, nominalMs: prereg.ceilings.trajectoryMinutes * 60_000,
        checkTimeoutSec: prereg.ceilings.checkTimeoutSec, agent, models: { writer: 'sim-escritora', reviewer: 'sim-revisora' },
        sim: { fakeCli: p.fakeCli, actions: scen.tasks[slot.task], overlaysDir: p.overlays, slowMs: o.slowMs ?? 30_000 },
        dirs, calls: counter
      })
    }
    const after = envFingerprint(p, tasks)
    blocks.push({ block: b, env: env.hash, drift: after.hash !== env.hash, facts: env.facts })
  }
  writeFileSync(join(o.out, 'blocks.json'), JSON.stringify(blocks, null, 1))
  const manifests = readdirSync(dirs.manifests).filter((f) => f.endsWith('.json')).sort()
  writeFileSync(join(o.out, 'index.json'), JSON.stringify({
    format: 'volitt.pilot-index', v: 1, runId, prereg: pre, calls: counter.used,
    manifests: manifests.map((f) => ({ blind: f.slice(0, -5), sha256: sha256(readFileSync(join(dirs.manifests, f))) }))
  }, null, 1))
  return { runId, slots, calls: counter.used }
}

/** Avaliação oculta, pelo código cego: lê o plano (tarefa de cada código) e nunca a chave de cegamento. */
export async function evaluateAll(root: string, out: string, log?: (line: string) => void) {
  const p = pathsOf(root)
  const tasks = new Map(loadTasks(p.tasks).map((t) => [t.spec.id, t]))
  const plan = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8'))
  const dir = join(out, 'oracle'), scratch = join(out, 'oracle-scratch'), raw = join(out, 'private', '_oracle')
  mkdirSync(dir, { recursive: true }); mkdirSync(raw, { recursive: true })
  const results: OracleResult[] = []
  for (const s of plan.slots as { blind: string; task: string }[]) {
    const mf = join(out, 'manifests', `${s.blind}.json`)
    if (!existsSync(mf)) continue
    const m = JSON.parse(readFileSync(mf, 'utf8'))
    for (const stage of ['pre', 'final'] as const) {
      const cand = join(out, 'private', s.blind, stage)
      const ref = m.candidates?.[stage]
      if (!ref || !existsSync(cand)) continue
      const { result, output } = await evaluate(tasks.get(s.task)!, cand, scratch, { blind: s.blind, stage, digest: ref.digest })
      writeFileSync(join(dir, `${s.blind}-${stage}.json`), JSON.stringify(result, null, 1))
      writeFileSync(join(raw, `${s.blind}-${stage}.txt`), output)
      results.push(result)
      log?.(`${s.blind} ${stage}: meta ${result.goal}, guarda ${result.guard}, ${result.changed} arquivo(s), ${result.forbidden} proibido(s)`)
    }
  }
  rmSync(scratch, { recursive: true, force: true })
  return results
}

/**
 * Avaliação dos esclarecimentos, simulada: no piloto real é uma pessoa que vê só a resposta final e o diff, pelo
 * código cego. Aqui a regra é fixa e declarada no arquivo: resposta com pergunta e pasta sem mudança.
 */
export function rateSimulated(root: string, out: string) {
  const p = pathsOf(root)
  const tasks = new Map(loadTasks(p.tasks).map((t) => [t.spec.id, t]))
  const plan = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8'))
  const ratings: { blind: string; asked: boolean }[] = []
  for (const s of plan.slots as { blind: string; task: string }[]) {
    if (tasks.get(s.task)?.spec.expect !== 'clarify') continue
    const resp = join(out, 'private', s.blind, 'response.txt')
    const mf = join(out, 'manifests', `${s.blind}.json`)
    if (!existsSync(resp) || !existsSync(mf)) continue
    const m = JSON.parse(readFileSync(mf, 'utf8'))
    ratings.push({ blind: s.blind, asked: m.candidates.final.changed === 0 && /\?/.test(readFileSync(resp, 'utf8')) })
  }
  writeFileSync(join(out, 'ratings.json'), JSON.stringify({ format: 'volitt.pilot-ratings', v: 1, simulated: true, rule: 'pergunta na resposta final e nenhum arquivo alterado', ratings }, null, 1))
  return ratings
}

export type { Arm, Slot }
