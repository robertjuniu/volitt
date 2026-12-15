// Recomposição do placar a partir de uma pasta de coleta (E6 · T26), como faria um revisor independente: confere o
// pré-registro, o índice de hashes, cada manifesto, o hash de cada tarefa e o ambiente dos blocos; junta os
// resultados do avaliador oculto e as avaliações humanas pelo código cego; só então abre a chave de cegamento.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseTrajectory, type TrajectoryManifest } from './manifest'
import type { OracleResult } from './oracle'
import { pathsOf, preregHash } from './paths'
import { ARMS, MAX_CALLS, type Arm } from './schedule'
import { analyze, outcomeOf, type Analysis, type MetricVersion, type Outcome } from './score'
import { loadTasks } from './spec'
import { sha256 } from './tree'

export interface Scored {
  analysis: Analysis; outcomes: Outcome[]; runId: string; simulated: boolean; ratingsSimulated: boolean; calls: number; facts: Record<string, string> | null
  /** Versão das métricas, a do pré-registro da coleta (POST-005): v1 histórica, v2 com as medidas separadas. */
  metrics: MetricVersion
}

const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'))

export function scoreRun(root: string, out: string): Scored {
  const p = pathsOf(root)
  const integrity: string[] = []
  // POST-005: a coleta é lida pela versão do pré-registro com que foi feita (a v1 continua com a leitura histórica).
  const collected = readFileSync(join(out, 'prereg.json'), 'utf8')
  let version = 2
  try { const v = JSON.parse(collected).v; if (typeof v === 'number' && p.preregs[v]) version = v } catch { /* conferido abaixo */ }
  const preText = readFileSync(p.preregs[version], 'utf8')
  const prereg = JSON.parse(preText)
  const pre = preregHash(preText)
  if (preregHash(collected) !== pre) integrity.push('o pré-registro da coleta não é o do repositório')
  const metrics: MetricVersion = version === 1 ? 'v1' : 'v2'
  const plan = readJson(join(out, 'plan.json'))
  const key = readJson(join(out, 'key.json'))
  if (plan.prereg !== pre) integrity.push('o plano é de outro pré-registro')
  if (key.runId !== plan.runId) integrity.push('a chave de cegamento é de outra coleta')
  const index = existsSync(join(out, 'index.json')) ? readJson(join(out, 'index.json')) : null
  if (!index) integrity.push('coleta sem índice (interrompida antes do fim)')
  if (index && (index.runId !== plan.runId || index.prereg !== pre)) integrity.push('o índice é de outra coleta ou de outro pré-registro')
  const indexed = new Map<string, string>((index?.manifests ?? []).map((m: any) => [m.blind, m.sha256]))
  // POST-009: sem blocks.json não dá para identificar o ambiente de nenhuma trajetória; o placar não avança.
  let blocks: { block: number; env: string; drift: boolean; facts: Record<string, string> }[] = []
  let blocksRead = false
  if (!existsSync(join(out, 'blocks.json'))) integrity.push('coleta sem blocks.json: o ambiente dos blocos não pode ser identificado')
  else {
    const b = readJson(join(out, 'blocks.json'))
    if (Array.isArray(b)) { blocks = b; blocksRead = true }
    else integrity.push('blocks.json inválido: o ambiente dos blocos não pode ser identificado')
  }
  for (const b of blocks) if (b.drift) integrity.push(`bloco ${b.block}: o ambiente mudou durante o bloco`)
  const envOf = new Map(blocks.map((b) => [b.block, b.env]))
  const tasks = new Map(loadTasks(p.tasks).map((t) => [t.spec.id, t]))

  const slots = plan.slots as { blind: string; task: string; block: number }[]
  const planned = slots.map((s) => {
    const t = tasks.get(s.task)
    if (!t) integrity.push(`${s.blind}: tarefa ${s.task} não existe mais`)
    if (!key.arms[s.blind]?.arm) integrity.push(`${s.blind}: sem braço na chave de cegamento`)
    return { blind: s.blind, task: s.task, block: s.block, arm: key.arms[s.blind]?.arm as Arm, class: t?.spec.class ?? 'local', expect: t?.spec.expect ?? 'change' }
  })
  // POST-009: uma atribuição de cada braço por tarefa, e cada código cego uma vez.
  if (new Set(slots.map((s) => s.blind)).size !== slots.length) integrity.push('código cego repetido no plano')
  for (const task of [...new Set(planned.map((s) => s.task))].sort()) {
    const arms = planned.filter((s) => s.task === task).map((s) => s.arm ?? '?').sort()
    if (arms.join() !== [...ARMS].sort().join()) integrity.push(`tarefa ${task}: braços ${arms.join(', ')} (esperado um de cada: ${ARMS.join(', ')})`)
  }
  for (const b of new Set(slots.map((s) => s.block))) if (blocksRead && !envOf.has(b)) integrity.push(`bloco ${b} sem registro de ambiente`)
  const ratingsFile = join(out, 'ratings.json')
  const ratings = existsSync(ratingsFile) ? readJson(ratingsFile) : { simulated: false, ratings: [] }
  const asked = new Map<string, boolean>(ratings.ratings.map((r: any) => [r.blind, r.asked]))
  const oracle = (blind: string, stage: string): OracleResult | null => {
    const f = join(out, 'oracle', `${blind}-${stage}.json`)
    return existsSync(f) ? readJson(f) : null
  }

  const mdir = join(out, 'manifests')
  const files = existsSync(mdir) ? readdirSync(mdir).filter((f) => f.endsWith('.json')) : []
  const outcomes: Outcome[] = []
  let simulated = true
  let calls = 0
  for (const f of files) {
    const blind = f.slice(0, -5)
    const raw = readFileSync(join(mdir, f))
    if (index && indexed.get(blind) !== sha256(raw)) integrity.push(`${blind}: manifesto fora do índice ou alterado depois da coleta`)
    const r = parseTrajectory(raw.toString('utf8'))
    if (!r.ok) { integrity.push(`${blind}: manifesto inválido (${r.problem})`); continue }
    const m: TrajectoryManifest = r.manifest
    if (m.blind !== blind) { integrity.push(`${blind}: o manifesto diz ser ${m.blind}`); continue }
    if (m.prereg !== pre) integrity.push(`${blind}: manifesto de outro pré-registro`)
    if (m.runId !== plan.runId) integrity.push(`${blind}: manifesto de outra coleta`)
    const slot = planned.find((s) => s.blind === blind)
    if (!slot || !slot.arm) { integrity.push(`${blind}: fora do plano ou da chave`); continue }
    if (slot.task !== m.task.id) integrity.push(`${blind}: tarefa do manifesto diferente da do plano`)
    // POST-009: o ambiente da trajetória é o do bloco registrado; bloco sem registro deixa a trajetória sem ambiente.
    if (m.block !== slot.block) integrity.push(`${blind}: bloco do manifesto (${m.block}) diferente do plano (${slot.block})`)
    if (blocksRead && !envOf.has(m.block)) integrity.push(`${blind}: bloco ${m.block} sem registro de ambiente`)
    else if (blocksRead && envOf.get(m.block) !== m.env) integrity.push(`${blind}: ambiente do manifesto diferente do registrado no bloco ${m.block}`)
    calls += m.calls.length
    if (tasks.get(m.task.id)?.hash !== m.task.hash) integrity.push(`${blind}: a tarefa mudou depois da coleta`)
    simulated &&= m.simulated
    outcomes.push(outcomeOf(m, {
      arm: slot.arm, class: slot.class, expect: slot.expect, final: oracle(blind, 'final'), pre: oracle(blind, 'pre'),
      asked: asked.has(blind) ? asked.get(blind)! : null, maxCalls: MAX_CALLS[slot.arm]
    }))
  }
  for (const b of indexed.keys()) if (!files.includes(`${b}.json`)) integrity.push(`${b}: está no índice e o manifesto sumiu`)
  // POST-009: o total de chamadas é recalculado dos manifestos; o índice tem de bater e a coleta tem de caber no teto.
  if (index && index.calls !== calls) integrity.push(`o índice diz ${index.calls} chamada(s) e os manifestos somam ${calls}`)
  const ceiling = prereg.ceilings?.collectionCalls
  if (typeof ceiling === 'number' && calls > ceiling) integrity.push(`${calls} chamada(s) na coleta, acima do teto de ${ceiling}`)
  const analysis = analyze(planned, outcomes, { minValidTriplets: prereg.gate.minValidTriplets, benefitTasksVsB: prereg.gate.proceed.benefitTasksVsB }, integrity, metrics)
  return { analysis, outcomes: outcomes.sort((a, b) => a.seq - b.seq), runId: plan.runId, simulated, ratingsSimulated: !!ratings.simulated, calls, facts: blocks[0]?.facts ?? null, metrics }
}
