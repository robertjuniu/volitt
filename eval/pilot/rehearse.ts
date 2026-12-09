// Ensaio simulado de ponta a ponta (E6 · T25): coleta, avaliação oculta e avaliação humana simulada.
// Uso: npm run pilot:rehearse -- [--saida <pasta>] [--teto-ms 8000] [--lento-ms 12000] [--tarefas L1,X3]
// Nenhuma chamada real: o executor recusa qualquer CLI que não seja o simulado enquanto a cota destinada for zero.
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collect, evaluateAll, rateSimulated } from './lib/run'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined }
const out = resolve(arg('--saida') ?? join(tmpdir(), 'volitt-pilot', new Date().toISOString().replace(/[:.]/g, '-')))
mkdirSync(out, { recursive: true })
const ceilingMs = Number(arg('--teto-ms') ?? 8000)
const slowMs = Number(arg('--lento-ms') ?? 12000)
const only = arg('--tarefas')?.split(',').map((s) => s.trim()).filter(Boolean)

console.log(`Ensaio simulado em ${out}`)
console.log(`Teto por trajetória no ensaio: ${ceilingMs} ms (o pré-registrado é 20 min; o manifesto guarda os dois).`)
const t0 = Date.now()
const r = await collect({ root, out, ceilingMs, slowMs, only, log: (l) => console.log(`  ${l}`) })
console.log(`Coleta: ${r.slots.length} trajetórias, ${r.calls} chamadas simuladas, ${((Date.now() - t0) / 1000).toFixed(1)} s.`)
console.log('Avaliação oculta (pelo código cego, sem a chave):')
await evaluateAll(root, out, (l) => console.log(`  ${l}`))
const ratings = rateSimulated(root, out)
console.log(`Avaliação dos esclarecimentos (simulada): ${ratings.length}.`)
console.log(`\nPara recompor o placar: npm run pilot:score -- "${out}"`)
process.exit(0)
