import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sortTasks } from '../src/tasks.mjs'

test('não altera a lista recebida', () => {
  const xs = [{ title: 'b', priority: 1, due: '2027-01-02' }, { title: 'a', priority: 2, due: '2027-01-01' }]
  const copy = structuredClone(xs)
  sortTasks(xs)
  assert.deepEqual(xs, copy)
})
