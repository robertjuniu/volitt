import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FileCache } from '../src/cache.mjs'
import { toKey } from '../src/paths.mjs'

test('mesmo arquivo com outra grafia', () => {
  const c = new FileCache()
  c.set('C:\\Proj\\a.txt', 1)
  assert.equal(c.get('c:/proj/A.TXT'), 1)
})

test('chave do caminho', () => {
  assert.equal(toKey('C:/Proj/Dir/'), 'c:\\proj\\dir')
})
