// Sorteio do piloto (E6 · T25): ordem A/B/C por tarefa, com as seis ordens equilibradas, tarefas repartidas por
// classe entre blocos (janelas de cota) e um código cego por trajetória. Determinístico pela semente pré-registrada.
export type Arm = 'A' | 'B' | 'C'
export const ARMS: Arm[] = ['A', 'B', 'C']
/** Teto de chamadas de cada braço (pré-registro: A 1, B 3, C 3). */
export const MAX_CALLS: Record<Arm, number> = { A: 1, B: 3, C: 3 }
export const ORDERS: Arm[][] =[['A', 'B', 'C'], ['A', 'C', 'B'], ['B', 'A', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B'], ['C', 'B', 'A']]

/** Gerador pseudoaleatório pequeno e reproduzível (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle<T>(xs: readonly T[], r: () => number): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export interface Slot {
  /** Posição na coleta (1, 2, …). */
  seq: number
  block: number
  task: string
  arm: Arm
  /** Código cego da trajetória: quem pontua só vê este código. */
  blind: string
  order: string
}
export interface Plan { seed: number; blocks: { block: number; tasks: { task: string; order: Arm[] }[] }[]; slots: Slot[] }

/**
 * Plano da coleta. As tarefas de cada classe são embaralhadas e distribuídas em rodízio entre os blocos; dentro do
 * bloco, a ordem das tarefas também é sorteada. As seis ordens entram o mesmo número de vezes (com 12 tarefas, duas).
 */
export function makePlan(tasks: { id: string; class: string }[], seed: number, blocks = 3): Plan {
  const r = rng(seed)
  const byClass = new Map<string, string[]>()
  for (const t of tasks) byClass.set(t.class, [...(byClass.get(t.class) ?? []), t.id])
  const dealt: string[][] = Array.from({ length: blocks }, () => [])
  let k = 0
  for (const cls of [...byClass.keys()].sort()) for (const id of shuffle(byClass.get(cls)!, r)) dealt[k++ % blocks].push(id)
  const orders = shuffle(Array.from({ length: Math.ceil(tasks.length / ORDERS.length) }, () => ORDERS).flat(), r).slice(0, tasks.length)
  const used = new Set<string>()
  const code = () => {
    for (;;) {
      const c = 'J' + Math.floor(r() * 0xffffff).toString(16).padStart(6, '0')
      if (!used.has(c)) { used.add(c); return c }
    }
  }
  const plan: Plan = { seed, blocks: [], slots: [] }
  let o = 0, seq = 0
  dealt.forEach((ids, b) => {
    const entry = { block: b + 1, tasks: [] as { task: string; order: Arm[] }[] }
    for (const task of shuffle(ids, r)) {
      const order = orders[o++]
      entry.tasks.push({ task, order })
      for (const arm of order) plan.slots.push({ seq: ++seq, block: b + 1, task, arm, blind: code(), order: order.join('') })
    }
    plan.blocks.push(entry)
  })
  return plan
}
