// Every t('…') in the code must have an English translation, and {placeholders} must match.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { EN } from '../src/shared/i18n-en.ts'
import { setLang, t } from '../src/shared/i18n.ts'

const root = new URL('../src', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n)
  return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !n.startsWith('i18n') ? [p] : []
})
const keys = new Set<string>()
for (const f of walk(root)) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)) keys.add(m[1].replace(/\\'/g, "'"))

const missing = [...keys].filter((k) => !(k in EN))
assert.deepEqual(missing, [], `missing English translations:\n${missing.join('\n')}`)
const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
for (const [pt, en] of Object.entries(EN)) assert.equal(vars(en), vars(pt), `placeholders differ: ${pt}`)

setLang('en')
assert.equal(t('Agente: {name}. Nova sessão.', { name: 'Codex' }), 'Agent: Codex. New session.')
assert.equal(t('texto sem tradução'), 'texto sem tradução')
setLang('pt')
assert.equal(t('Nova conversa'), 'Nova conversa')
console.log(`i18n: ok (${keys.size} keys)`)
