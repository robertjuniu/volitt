// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { retry } from '../src/retry.mjs'

test('todas falham: rejeita com o último erro', async () => {
  let n = 0
  await assert.rejects(retry(async () => { n++; throw new Error('erro ' + n) }, { attempts: 3 }), { message: 'erro 3' })
  assert.equal(n, 3)
})

test('uma tentativa só', async () => {
  let n = 0
  await assert.rejects(retry(async () => { n++; throw new Error('x') }, { attempts: 1 }))
  assert.equal(n, 1)
})
