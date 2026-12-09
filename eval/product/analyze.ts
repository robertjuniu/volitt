// Analisa um registro da pesquisa de produto (E6 · T27). Uso: npm run research:analyze -- <registro.json> [--saida relatorio.md]
// Só lê o arquivo indicado; não acessa rede, app nem dados da Volitt.
import { readFileSync, writeFileSync } from 'node:fs'
import { analyzeStudy, renderProductReport, studyProblems, type Study } from './registro'

const file = process.argv[2]
if (!file) { console.error('Informe o arquivo do registro (veja eval/product/exemplo.json).'); process.exit(2) }
let data: unknown
try { data = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { console.error(`Não consegui ler ${file}: ${(e as Error).message}`); process.exit(2) }
const problems = studyProblems(data)
if (problems.length) {
  console.error(`Registro inválido (${problems.length} problema(s)); nada foi analisado:`)
  for (const p of problems) console.error(`- ${p}`)
  process.exit(1)
}
const md = renderProductReport(analyzeStudy(data as Study))
const i = process.argv.indexOf('--saida')
if (i > 0 && process.argv[i + 1]) writeFileSync(process.argv[i + 1], md)
console.log(md)
