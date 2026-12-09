import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRow } from '../src/csv.mjs'

test('campos simples aparados', () => {
  assert.deepEqual(parseRow(' a , b ,c'), ['a', 'b', 'c'])
})

test('vírgula entre aspas', () => {
  assert.deepEqual(parseRow('a,"b, c"'), ['a', 'b, c'])
})

test('aspas duplicadas', () => {
  assert.deepEqual(parseRow('"d ""e"""'), ['d "e"'])
})
