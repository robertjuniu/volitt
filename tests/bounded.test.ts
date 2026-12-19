// Saída limitada durante a leitura (src/main/bounded.ts, E4 · T16): o processo escreve o quanto quiser; o app guarda
// só um teto, com a marca de corte e o total lido. Funções puras, sem processo.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { headBuffer, lineSplitter, tailBuffer } from '../src/main/bounded.ts'

describe('tailBuffer: guarda o fim, conta o total', () => {
  test('abaixo do teto: texto inteiro, sem corte', () => {
    const b = tailBuffer(10)
    b.push('abc'); b.push('def')
    assert.equal(b.kept(), 'abcdef')
    assert.equal(b.total, 6)
    assert.equal(b.cut, false)
  })

  test('acima do teto: só os últimos caracteres, e o total de tudo o que passou', () => {
    const b = tailBuffer(10)
    for (let i = 0; i < 1000; i++) b.push('0123456789')
    assert.equal(b.kept(), '0123456789')
    assert.equal(b.total, 10_000)
    assert.equal(b.cut, true)
  })

  test('a memória fica perto do teto mesmo com pedaços pequenos sem fim', () => {
    const b = tailBuffer(1000)
    for (let i = 0; i < 100_000; i++) b.push('x')
    assert.ok(b.held() <= 2000, `guardou ${b.held()}`)
    assert.equal(b.kept().length, 1000)
  })
})

describe('headBuffer: guarda o começo', () => {
  test('acima do teto: o começo e o total', () => {
    const b = headBuffer(5)
    b.push('abc'); b.push('defgh'); b.push('ijk')
    assert.equal(b.kept(), 'abcde')
    assert.equal(b.total, 11)
    assert.equal(b.cut, true)
  })
})

describe('lineSplitter com teto por linha', () => {
  const collect = (max: number) => {
    const lines: string[] = [], cuts: number[] = []
    const sp = lineSplitter((l) => lines.push(l), max, (n) => cuts.push(n))
    return { sp, lines, cuts }
  }

  test('linhas normais, com \\r\\n, chegando em pedaços', () => {
    const { sp, lines, cuts } = collect(100)
    sp.push('a\r\nb'); sp.push('c\nd'); sp.flush()
    assert.deepEqual(lines, ['a', 'bc', 'd'])
    assert.deepEqual(cuts, [])
  })

  test('linha sem fim acima do teto: descartada com o total; a seguinte volta ao normal', () => {
    const { sp, lines, cuts } = collect(10)
    for (let i = 0; i < 50; i++) sp.push('xxxxxxxxxx')  // 500 caracteres sem \n
    sp.push('yy\nok\n')
    assert.deepEqual(lines, ['ok'])
    assert.deepEqual(cuts, [502])
  })

  test('linha longa num pedaço só também é cortada', () => {
    const { sp, lines, cuts } = collect(10)
    sp.push('z'.repeat(40) + '\ncurta\n')
    assert.deepEqual(lines, ['curta'])
    assert.deepEqual(cuts, [40])
  })

  test('fim do fluxo no meio de uma linha grande: conta o corte, não emite pedaço', () => {
    const { sp, lines, cuts } = collect(10)
    sp.push('w'.repeat(25)); sp.flush()
    assert.deepEqual(lines, [])
    assert.deepEqual(cuts, [25])
  })
})
