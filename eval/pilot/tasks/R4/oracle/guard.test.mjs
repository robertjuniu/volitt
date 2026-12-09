// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { retry } from '../src/retry.mjs'

test('primeira dá certo', async () => {
  let n = 0
  assert.equal(await retry(async () => { n++; return 7 }), 7)
  assert.equal(n, 1)
})

test('passa o número da tentativa', async () => {
  const seen = []
  await retry(async (i) => {
    seen.push(i)
    if (i < 3) throw new Error('x')
    return i
  })
  assert.deepEqual(seen, [1, 2, 3])
})
