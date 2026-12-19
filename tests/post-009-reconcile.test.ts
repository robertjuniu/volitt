// POST-009 (auditoria pós-implementação): o placar só avança com o ambiente identificado e as chamadas reconciliadas.
// Cada caso é uma cópia da mesma coleta simulada com uma inconsistência isolada: sem blocks.json e índice com zero
// chamadas (H), bloco faltando, ambiente divergente, custo divergente, manifesto faltante e braço duplicado. Esperado:
// o portão pausa e o motivo aparece. Controle: a cópia íntegra reconcilia manifestos, chamadas e ambiente.
// Cobertura: coleta real pelo executor do piloto com o CLI simulado (nenhum modelo nem CLI real), placar recomposto só
// da pasta (scoreRun), como faria um revisor independente.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { collect, evaluateAll, rateSimulated } from '../eval/pilot/lib/run.ts'
import { scoreRun } from '../eval/pilot/lib/score-run.ts'

const ROOT = join(import.meta.dirname, '..')
const skip = process.platform !== 'win32' && 'fluxo automatizado restrito ao Windows local'

describe('POST-009 · reconciliação do placar', { skip }, () => {
  const out = mkdtempSync(join(tmpdir(), 'volitt-p009-'))
  const copies: string[] = []
  after(() => { for (const d of [out, ...copies]) rmSync(d, { recursive: true, force: true }) })
  before(async () => {
    await collect({ root: ROOT, out, ceilingMs: 60_000, only: ['L4'] })
    await evaluateAll(ROOT, out)
    rateSimulated(ROOT, out)
  })
  /** Cópia da coleta (sem as pastas de trabalho), com a alteração aplicada. */
  const copy = (change: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'volitt-p009-copia-'))
    copies.push(dir)
    cpSync(out, dir, { recursive: true, filter: (f) => !/[\\/](work|private)([\\/]|$)/.test(f.slice(out.length)) })
    change(dir)
    return dir
  }
  const json = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'))
  const put = (dir: string, f: string, v: unknown) => writeFileSync(join(dir, f), JSON.stringify(v, null, 1))
  const manifestCalls = (dir: string) => readdirSync(join(dir, 'manifests')).reduce((s, f) => s + json(join(dir, 'manifests'), f).calls.length, 0)
  /** O portão pausou pelo aparato e o motivo está na lista. */
  const paused = (dir: string, why: RegExp) => {
    const s = scoreRun(ROOT, dir)
    assert.ok(s.analysis.integrity.some((x) => why.test(x)), `motivo ${why} em ${JSON.stringify(s.analysis.integrity)}`)
    assert.ok(s.analysis.gate.instrument.some((x) => why.test(x)))
    assert.equal(s.analysis.gate.pass, false)
    assert.equal(s.analysis.decision.kind, 'pausar')
    assert.ok(s.analysis.decision.reasons.some((r) => /problema\(s\) do aparato/.test(r)), JSON.stringify(s.analysis.decision.reasons))
    return s
  }

  test('controle: a coleta íntegra reconcilia manifestos, chamadas e ambiente de cada bloco', () => {
    const s = scoreRun(ROOT, copy(() => {}))
    assert.deepEqual(s.analysis.integrity, [])
    assert.deepEqual(s.analysis.gate.instrument, [])
    assert.equal(s.analysis.found, 3)
    assert.equal(s.calls, manifestCalls(out))
    assert.equal(json(out, 'index.json').calls, s.calls)
    assert.ok(s.facts, 'ambiente identificado')
  })

  test('H: sem blocks.json e índice com zero chamadas: pausa, e as chamadas vêm dos manifestos', () => {
    const dir = copy((d) => { rmSync(join(d, 'blocks.json')); put(d, 'index.json', { ...json(d, 'index.json'), calls: 0 }) })
    const s = paused(dir, /sem blocks\.json/)
    assert.ok(s.analysis.integrity.some((x) => /o índice diz 0 chamada\(s\) e os manifestos somam \d+/.test(x)), JSON.stringify(s.analysis.integrity))
    assert.equal(s.calls, manifestCalls(dir), 'o total exibido é o dos manifestos, não o do índice')
    assert.ok(s.calls > 0)
  })

  test('bloco faltando no blocks.json: as trajetórias dele ficam sem ambiente e o portão pausa', () => {
    const dir = copy((d) => {
      const blocks = json(d, 'blocks.json')
      const m = json(join(d, 'manifests'), readdirSync(join(d, 'manifests'))[0])
      put(d, 'blocks.json', blocks.filter((b: { block: number }) => b.block !== m.block))
    })
    paused(dir, /bloco \d+ sem registro de ambiente/)
  })

  test('ambiente do bloco diferente do registrado no manifesto: pausa', () => {
    const dir = copy((d) => put(d, 'blocks.json', json(d, 'blocks.json').map((b: object) => ({ ...b, env: 'f'.repeat(64) }))))
    paused(dir, /ambiente do manifesto diferente do registrado no bloco/)
  })

  test('custo divergente: índice com chamadas a mais que os manifestos: pausa', () => {
    const dir = copy((d) => { const i = json(d, 'index.json'); put(d, 'index.json', { ...i, calls: i.calls + 5 }) })
    paused(dir, /o índice diz \d+ chamada\(s\) e os manifestos somam \d+/)
  })

  test('manifesto faltante (tirado também do índice): trajetória sem manifesto pausa', () => {
    const dir = copy((d) => {
      const i = json(d, 'index.json')
      const gone = i.manifests[0].blind
      rmSync(join(d, 'manifests', `${gone}.json`))
      put(d, 'index.json', { ...i, manifests: i.manifests.slice(1) })
    })
    const s = scoreRun(ROOT, dir)
    assert.equal(s.analysis.missingManifests.length, 1)
    assert.equal(s.analysis.decision.kind, 'pausar')
    assert.ok(s.analysis.decision.reasons.some((r) => /sem manifesto/.test(r)))
  })

  test('braço duplicado na chave (A, A, B em vez de A, B, C): a trinca não vale e o portão pausa', () => {
    const dir = copy((d) => {
      const k = json(d, 'key.json')
      const c = Object.keys(k.arms).find((b) => k.arms[b].arm === 'C')!
      k.arms[c].arm = 'A'
      put(d, 'key.json', k)
    })
    const s = paused(dir, /tarefa L4: braços A, A, B/)
    assert.equal(s.analysis.triplets.find((t) => t.task === 'L4')?.valid, false)
  })
})
