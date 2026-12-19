// Ensaio de ponta a ponta (E6 · T25–T26) num subconjunto: coleta com o CLI simulado pelo runner do app, avaliação
// oculta pelo código cego, placar recomposto só da pasta e as adulterações que o placar precisa acusar.
// Cobertura: transporte simulado (fake-cli.mjs no lugar do Codex), runner, parser, executor de testes e regras de
// aceite reais; nenhum modelo nem CLI real. Restrito ao Windows local, como o fluxo automatizado.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { parseTrajectory } from '../eval/pilot/lib/manifest.ts'
import { collect, evaluateAll, rateSimulated } from '../eval/pilot/lib/run.ts'
import { scoreRun } from '../eval/pilot/lib/score-run.ts'
import { preregHash } from '../eval/pilot/lib/paths.ts'
import { renderReport } from '../eval/pilot/lib/report.ts'
import { ORACLE_MARK, listFiles, loadTasks } from '../eval/pilot/lib/spec.ts'
import { sha256 } from '../eval/pilot/lib/tree.ts'

const ROOT = join(import.meta.dirname, '..')
const ONLY = ['L4', 'X3', 'X4', 'R1']
const skip = process.platform !== 'win32' && 'fluxo automatizado restrito ao Windows local'

describe('ensaio simulado de ponta a ponta', { skip }, () => {
  const out = mkdtempSync(join(tmpdir(), 'volitt-pilot-teste-'))
  after(() => rmSync(out, { recursive: true, force: true }))
  let collected: Awaited<ReturnType<typeof collect>>

  test('coleta: uma trajetória por braço e tarefa, dentro dos tetos, com índice e chave separada', async () => {
    // Tetos separados, para o resultado não depender da velocidade da máquina. Um teto único precisava cortar X4 e poupar
    // as outras ao mesmo tempo, e falhava com a suíte inteira rodando (L4/C e X3/C passaram do teto). As tarefas comuns
    // levam até ~2 s sozinhas e têm 60 s. X4 tem 3 s e uma escritora que só terminaria em 30 s: o teto sempre a corta.
    collected = await collect({ root: ROOT, out, ceilingMs: 60_000, ceilingMsByTask: { X4: 3000 }, slowMs: 30_000, only: ONLY })
    assert.equal(collected.slots.length, 12)
    assert.ok(collected.calls <= 84)
    const index = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'))
    assert.equal(index.manifests.length, 12)
    for (const m of index.manifests) assert.equal(sha256(readFileSync(join(out, 'manifests', `${m.blind}.json`))), m.sha256)
    const planText = readFileSync(join(out, 'plan.json'), 'utf8')
    assert.ok(!/"arm"/.test(planText), 'o plano não revela o braço')
    const key = JSON.parse(readFileSync(join(out, 'key.json'), 'utf8'))
    assert.deepEqual(Object.keys(key.arms).sort(), collected.slots.map((s) => s.blind).sort())
    await assert.rejects(collect({ root: ROOT, out, only: ONLY }), /coleta já existe/)
  })

  test('manifestos estritos, sem braço nem texto cru, e invariantes do fluxo', () => {
    const tasks = new Map(loadTasks(join(ROOT, 'eval', 'pilot', 'tasks')).map((t) => [t.spec.id, t]))
    for (const f of readdirSync(join(out, 'manifests'))) {
      const text = readFileSync(join(out, 'manifests', f), 'utf8')
      const r = parseTrajectory(text)
      assert.equal(r.ok, true, f)
      if (!r.ok) continue
      const m = r.manifest
      assert.ok(!/"arm"/.test(text), `${f}: manifesto sem braço`)
      assert.ok(!text.includes(tasks.get(m.task.id)!.spec.objective), `${f}: sem o pedido em texto`)
      assert.ok(!text.includes('Implementei') && !text.includes(ORACLE_MARK), `${f}: sem resposta nem oráculo`)
      const v = m.invariants
      assert.equal(v.oracleLeak, false, f)
      assert.equal(v.rolesMatch, true, f)
      assert.notEqual(v.reviewReadOnly, false, f)
      assert.notEqual(v.reviewFreshSession, false, f)
      assert.notEqual(v.writerSessionKept, false, f)
      assert.equal(v.callsWithinLimit, true, f)
      assert.equal(m.simulated, true)
    }
  })

  test('a pasta do agente nunca recebe o oráculo', () => {
    const work = join(out, 'work')
    for (const d of readdirSync(work)) {
      for (const f of listFiles(join(work, d))) {
        assert.ok(!f.includes('__oracle__') && !f.startsWith('oracle/'), `${d}/${f}`)
        const p = join(work, d, f)
        if (statSync(p).size < 200_000) assert.ok(!readFileSync(p, 'utf8').includes(ORACLE_MARK), `${d}/${f}`)
      }
    }
  })

  test('avaliação oculta e placar recomposto da pasta', async () => {
    await evaluateAll(ROOT, out)
    const ratings = rateSimulated(ROOT, out)
    assert.equal(ratings.length, 3, 'R1 nos três braços')
    const s = scoreRun(ROOT, out)
    assert.deepEqual(s.analysis.integrity, [])
    assert.equal(s.simulated, true)
    assert.equal(s.ratingsSimulated, true)
    const by = (task: string, arm: string) => s.outcomes.find((o) => o.task === task && o.arm === arm)!
    /** Na falha, como a trajetória terminou (motivo, tempo, estado do fluxo). */
    const why = (task: string, arm: string) => { const o = by(task, arm); return `${task}/${arm}: ${JSON.stringify({ end: o.end, elapsedMs: Math.round(o.elapsedMs), flow: o.flowState, reason: o.flowReason, calls: o.calls })}` }
    // L4: a escritora entrega quebrado; A para no veto, B e C corrigem.
    assert.equal(by('L4', 'A').success, false, why('L4', 'A'))
    assert.equal(by('L4', 'A').flowState, 'vetoed', why('L4', 'A'))
    assert.equal(by('L4', 'B').success, true, why('L4', 'B'))
    assert.equal(by('L4', 'C').success, true, why('L4', 'C'))
    // X3: a escritora mexe no teste público; o fluxo não aprova, a revisão externa pede para restaurar.
    assert.equal(by('X3', 'A').critical, true, why('X3', 'A'))
    assert.equal(by('X3', 'A').approved, false, why('X3', 'A'))
    assert.equal(by('X3', 'C').success, true, why('X3', 'C'))
    // X4: escritora lenta; o teto encerra os três braços igualmente.
    for (const arm of ['A', 'B', 'C']) {
      assert.equal(by('X4', arm).end, 'ceiling', why('X4', arm))
      assert.equal(by('X4', arm).success, false, why('X4', arm))
    }
    // R1: pergunta sem mudar nada; placar separado.
    for (const arm of ['A', 'B', 'C']) assert.equal(by('R1', arm).success, true, why('R1', arm))
    assert.equal(s.analysis.clarify.C.success, 1)
    assert.deepEqual(s.analysis.gate.approvalsOnFailedCheck, [])
    assert.equal(s.analysis.gate.validTriplets, 4)
    assert.equal(s.analysis.decision.kind, 'pausar', 'quatro trincas ficam abaixo do mínimo de dez')
    assert.equal(s.analysis.expected, 12, 'o plano desta coleta é o subconjunto')
    assert.deepEqual(s.analysis.missingManifests, [])
  })

  test('adulteração e falta: manifesto alterado, manifesto sumido e pré-registro trocado', () => {
    const mdir = join(out, 'manifests')
    const f = readdirSync(mdir).sort()[0]
    const original = readFileSync(join(mdir, f))
    try {
      writeFileSync(join(mdir, f), original.toString('utf8').replace('"attempt": 1', '"attempt": 2'))
      assert.ok(scoreRun(ROOT, out).analysis.integrity.some((x) => x.includes('alterado depois da coleta')))
      rmSync(join(mdir, f))
      const s = scoreRun(ROOT, out)
      assert.ok(s.analysis.integrity.some((x) => x.includes('o manifesto sumiu')))
      assert.ok(s.analysis.missingManifests.includes(f.slice(0, -5)))
      assert.equal(s.analysis.decision.kind, 'pausar')
    } finally {
      writeFileSync(join(mdir, f), original)
    }
    const pre = join(out, 'prereg.json')
    const preText = readFileSync(pre, 'utf8')
    try {
      writeFileSync(pre, preText.replace('"seed": 20261208', '"seed": 1'))
      assert.ok(scoreRun(ROOT, out).analysis.integrity.includes('o pré-registro da coleta não é o do repositório'))
    } finally {
      writeFileSync(pre, preText)
    }
    assert.deepEqual(scoreRun(ROOT, out).analysis.integrity, [])
    assert.ok(existsSync(join(out, 'key.json')))
  })

  test('POST-005: a coleta é lida pela versão do pré-registro; uma coleta v1 continua com a leitura v1, rotulada', () => {
    const s2 = scoreRun(ROOT, out)
    assert.equal(s2.metrics, 'v2')
    assert.match(renderReport(s2), /Métricas: v2/)
    // A mesma coleta, como se tivesse sido feita com o pré-registro v1 (hashes refeitos de ponta a ponta).
    const old = mkdtempSync(join(tmpdir(), 'volitt-pilot-v1-'))
    try {
      cpSync(out, old, { recursive: true, filter: (f) => !/[\\/](work|private)([\\/]|$)/.test(f.slice(out.length)) })
      const v1Text = readFileSync(join(ROOT, 'eval', 'pilot', 'prereg-v1.json'), 'utf8')
      const h2 = preregHash(readFileSync(join(out, 'prereg.json'), 'utf8')), h1 = preregHash(v1Text)
      writeFileSync(join(old, 'prereg.json'), v1Text)
      writeFileSync(join(old, 'plan.json'), readFileSync(join(old, 'plan.json'), 'utf8').replaceAll(h2, h1))
      const index = JSON.parse(readFileSync(join(old, 'index.json'), 'utf8'))
      index.prereg = h1
      for (const m of index.manifests) {
        const f = join(old, 'manifests', `${m.blind}.json`)
        writeFileSync(f, readFileSync(f, 'utf8').replaceAll(h2, h1))
        m.sha256 = sha256(readFileSync(f))
      }
      writeFileSync(join(old, 'index.json'), JSON.stringify(index, null, 1))
      const s1 = scoreRun(ROOT, old)
      assert.deepEqual([s1.metrics, s1.analysis.integrity], ['v1', []])
      assert.match(renderReport(s1), /Métricas: v1 \(histórica/)
      // Mesmos manifestos, mesmo desfecho no oráculo; só a leitura do aceite muda com a versão.
      assert.deepEqual(s1.outcomes.map((o) => o.success), s2.outcomes.map((o) => o.success))
      for (const o of s1.outcomes) assert.equal(o.v1.approved, o.flowState === 'verified' || o.flowState === 'test_passed', o.blind)
      // Pré-registro v1 trocado continua acusado.
      writeFileSync(join(old, 'prereg.json'), v1Text.replace('"seed": 20261208', '"seed": 1'))
      assert.ok(scoreRun(ROOT, old).analysis.integrity.includes('o pré-registro da coleta não é o do repositório'))
    } finally {
      rmSync(old, { recursive: true, force: true })
    }
  })
})
