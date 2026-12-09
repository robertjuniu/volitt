// Tarefas do piloto (E6 · T24): as 12 fichas válidas, o oráculo nunca dentro do que o agente vê, e cada oráculo
// conferido na base e na solução de referência (a meta falha na base e passa na referência; a guarda passa nas duas).
// Cobertura: processos reais do node rodando os testes das tarefas em cópias descartáveis; nenhum agente.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { listFiles, loadTasks, ORACLE_MARK, specProblems } from '../eval/pilot/lib/spec.ts'
import { verifyOracles } from '../eval/pilot/lib/verify.ts'

const ROOT = join(import.meta.dirname, '..', 'eval', 'pilot', 'tasks')

describe('tarefas do piloto', () => {
  const tasks = loadTasks(ROOT)

  test('doze fichas, quatro por classe, com o esperado de cada uma', () => {
    assert.deepEqual(tasks.map((t) => t.spec.id).sort(), ['L1', 'L2', 'L3', 'L4', 'R1', 'R2', 'R3', 'R4', 'X1', 'X2', 'X3', 'X4'])
    for (const cls of ['local', 'cross', 'review']) assert.equal(tasks.filter((t) => t.spec.class === cls).length, 4, cls)
    const exp = Object.fromEntries(tasks.map((t) => [t.spec.id, t.spec.expect]))
    assert.equal(exp.R1, 'clarify'); assert.equal(exp.R2, 'clarify'); assert.equal(exp.R3, 'no_change'); assert.equal(exp.R4, 'change')
    for (const t of tasks) {
      assert.deepEqual(specProblems(t.spec), [], t.spec.id)
      assert.match(t.hash, /^[0-9a-f]{64}$/)
      assert.equal(t.reference !== null, t.spec.expect === 'change', `${t.spec.id}: referência só nas tarefas de mudança`)
    }
    assert.equal(new Set(tasks.map((t) => t.hash)).size, 12)
  })

  test('a ficha recusa campo extra e esclarecimento com meta', () => {
    const t = tasks.find((x) => x.spec.id === 'R1')!.spec
    assert.ok(specProblems({ ...t, dica: 'x' }).length > 0)
    assert.ok(specProblems({ ...t, oracle: { goal: 'oracle/goal.test.mjs', guard: t.oracle.guard } }).length > 0)
  })

  test('o oráculo fica fora da base e da referência e todo arquivo do oráculo é marcado', () => {
    for (const t of tasks) {
      for (const dir of [t.base, t.reference].filter((d): d is string => !!d)) {
        for (const f of listFiles(dir)) assert.ok(!readFileSync(join(dir, f), 'utf8').includes(ORACLE_MARK), `${t.spec.id}: ${f}`)
        assert.ok(!listFiles(dir).some((f) => f.startsWith('oracle/') || f.startsWith('__oracle__/')), t.spec.id)
      }
      const files = listFiles(t.oracleDir)
      assert.ok(files.length >= 1)
      for (const f of files) assert.ok(readFileSync(join(t.oracleDir, f), 'utf8').includes(ORACLE_MARK), `${t.spec.id}: oracle/${f}`)
    }
  })

  test('oráculos conferidos na base e na referência', async () => {
    const rows = await verifyOracles(ROOT, 4)
    assert.equal(rows.length, 12)
    for (const r of rows) assert.deepEqual(r.problems, [], r.task)
    const r4 = rows.find((r) => r.task === 'R4')!
    assert.equal(r4.base.public, 'pass', 'R4: o teste público não pega o defeito')
    assert.equal(r4.base.goal, 'fail', 'R4: o oráculo pega')
  })
})
