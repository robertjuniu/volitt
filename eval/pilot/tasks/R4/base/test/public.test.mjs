import { test } from 'node:test'
import assert from 'node:assert/strict'
import { retry } from '../src/retry.mjs'

test('dá certo na segunda', async () => {
  let n = 0
  const v = await retry(async () => {
    n++
    if (n < 2) throw new Error('falhou')
    return 'ok'
  })
  assert.equal(v, 'ok')
  assert.equal(n, 2)
})
