// Confere os oráculos das 12 tarefas (E6 · T24). Uso: npm run pilot:verify
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyOracles } from './lib/verify'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const rows = await verifyOracles(join(root, 'eval', 'pilot', 'tasks'))
const v = (x: string) => x.padEnd(7)
console.log('Tarefa  Esperado   Base (público/meta/guarda)   Referência (público/meta/guarda)')
for (const r of rows) {
  const ref = r.reference ? `${v(r.reference.public)} ${v(r.reference.goal)} ${v(r.reference.guard)}` : '—'
  console.log(`${r.task.padEnd(7)} ${r.expect.padEnd(10)} ${v(r.base.public)} ${v(r.base.goal)} ${v(r.base.guard)}   ${ref}${r.problems.length ? `   ✗ ${r.problems.join('; ')}` : '   ✓'}`)
}
const bad = rows.filter((r) => r.problems.length)
console.log(bad.length ? `\n${bad.length} tarefa(s) com oráculo inválido.` : `\nOs ${rows.length} oráculos se comportam como a ficha diz. Falta a conferência por outra pessoa (curadoria independente).`)
process.exit(bad.length ? 1 : 0)
