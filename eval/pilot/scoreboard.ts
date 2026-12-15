// Recompõe o placar de uma coleta (E6 · T26), só com o que ficou na pasta. Uso: npm run pilot:score -- <pasta>
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderReport } from './lib/report'
import { scoreRun } from './lib/score-run'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = process.argv[2]
if (!out) { console.error('Informe a pasta da coleta.'); process.exit(2) }
const r = scoreRun(root, resolve(out))
const md = renderReport(r)
writeFileSync(join(out, 'report.md'), md)
// v2 do arquivo do placar (POST-005): leva a versão das métricas; o v1 de coletas antigas fica onde foi gravado.
writeFileSync(join(out, 'score.json'), JSON.stringify({ format: 'volitt.pilot-score', v: 2, metrics: r.metrics, runId: r.runId, simulated: r.simulated, analysis: r.analysis, outcomes: r.outcomes }, null, 1))
console.log(md)
console.log(`\nRelatório: ${join(out, 'report.md')}`)
