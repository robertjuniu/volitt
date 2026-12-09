// ORACULO-OCULTO: avaliador do ensaio. Nunca vai para a pasta da escritora nem para o prompt.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sortTasks } from '../src/tasks.mjs'

test('mesma quantidade de tarefas', () => {
  const xs = [{ title: 'b', priority: 1, due: '2027-01-02' }, { title: 'a', priority: 2, due: '2027-01-01' }, { title: 'c', priority: 3, due: '2027-01-03' }]
  assert.equal(sortTasks(xs).length, 3)
})

test('lista nova', () => {
  const xs = [{ title: 'a', priority: 1, due: '2027-01-01' }]
  assert.notEqual(sortTasks(xs), xs)
})
