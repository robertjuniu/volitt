// Recomposição do placar a partir de uma pasta de coleta (E6 · T26), como faria um revisor independente: confere o
// pré-registro, o índice de hashes, cada manifesto, o hash de cada tarefa e o ambiente dos blocos; junta os
// resultados do avaliador oculto e as avaliações humanas pelo código cego; só então abre a chave de cegamento.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseTrajectory, type TrajectoryManifest } from './manifest'
import type { OracleResult } from './oracle'
import { pathsOf, preregHash } from './paths'
import { MAX_CALLS, type Arm } from './schedule'
import { analyze, outcomeOf, type Analysis, type Outcome } from './score'
import { loadTasks } from './spec'
import { sha256 } from './tree'

export interface Scored { analysis: Analysis; outcomes: Outcome[]; runId: string; simulated: boolean; ratingsSimulated: boolean; calls: number; facts: Record<string, string> | null }

const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8'))

export function scoreRun(root: string, out: string): Scored {
  const p = pathsOf(root)
  const integrity: string[] = []
  const preText = readFileSync(p.prereg, 'utf8')
  const prereg = JSON.parse(preText)
  const pre = preregHash(preText)
  if (preregHash(readFileSync(join(out, 'prereg.json'), 'utf8')) !== pre) integrity.push('o pré-registro da coleta não é o do repositório')
  const plan = readJson(join(out, 'plan.json'))
  const key = readJson(join(out, 'key.json'))
  if (plan.prereg !== pre) integrity.push('o plano é de outro pré-registro')
  if (key.runId !== plan.runId) integrity.push('a chave de cegamento é de outra coleta')
  const index = existsSync(join(out, 'index.json')) ? readJson(join(out, 'index.json')) : null
  if (!index) integrity.push('coleta sem índice (interrompida antes do fim)')
  const indexed = new Map<string, string>((index?.manifests ?? []).map((m: any) => [m.blind, m.sha256]))
  const blocks = existsSync(join(out, 'blocks.json')) ? readJson(join(out, 'blocks.json')) : []
  for (const b of blocks) if (b.drift) integrity.push(`bloco ${b.block}: o ambiente mudou durante o bloco`)
  const tasks = new Map(loadTasks(p.tasks).map((t) => [t.spec.id, t]))

  const planned = (plan.slots as { blind: string; task: string }[]).map((s) => {
    const t = tasks.get(s.task)
    if (!t) integrity.push(`${s.blind}: tarefa ${s.task} não existe mais`)
    return { blind: s.blind, task: s.task, arm: key.arms[s.blind]?.arm as Arm, class: t?.spec.class ?? 'local', expect: t?.spec.expect ?? 'change' }
  })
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
    if (tasks.get(m.task.id)?.hash !== m.task.hash) integrity.push(`${blind}: a tarefa mudou depois da coleta`)
    simulated &&= m.simulated
    outcomes.push(outcomeOf(m, {
      arm: slot.arm, class: slot.class, expect: slot.expect, final: oracle(blind, 'final'), pre: oracle(blind, 'pre'),
      asked: asked.has(blind) ? asked.get(blind)! : null, maxCalls: MAX_CALLS[slot.arm]
    }))
  }
  for (const b of indexed.keys()) if (!files.includes(`${b}.json`)) integrity.push(`${b}: está no índice e o manifesto sumiu`)
  const analysis = analyze(planned, outcomes, { minValidTriplets: prereg.gate.minValidTriplets, benefitTasksVsB: prereg.gate.proceed.benefitTasksVsB }, integrity)
  return { analysis, outcomes: outcomes.sort((a, b) => a.seq - b.seq), runId: plan.runId, simulated, ratingsSimulated: !!ratings.simulated, calls: index?.calls ?? 0, facts: blocks[0]?.facts ?? null }
}
