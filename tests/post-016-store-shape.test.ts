// POST-016 (auditoria pós-implementação): histórico com JSON válido e estrutura que a tela não abre. Cobertura: o
// carregador do processo principal (src/main/store.ts, o que 'store:load' devolve) com pastas sintéticas; nenhum
// histórico da pessoa é usado. Esperado: objeto incompleto nunca substitui uma cópia íntegra, os originais ficam
// guardados ao lado e o motivo vai no resultado (o aviso de "Histórico recuperado" usa esse motivo).
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { loadStore, storeFiles, Store } from '../src/main/store.ts'
import { isStoreData } from '../src/main/ipc-guard.ts'
import { defaults } from '../src/renderer/src/state.ts'
import './support/window.ts'

const root = mkdtempSync(join(tmpdir(), 'volitt-post016-'))
after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const fresh = () => { const d = join(root, `d${++n}`); mkdirSync(d); return join(d, 'volitt.json') }
const good = (title: string, extra: object = {}) => ({
  version: 1, settings: { lang: 'pt' }, connections: [], agents: [], profiles: [],
  conversations: [{ id: 'c1', title, updatedAt: 1, panes: [{ messages: [{ id: 'm1', from: 'user', parts: [{ k: 'text', text: 'oi' }], ts: 1 }] }, { messages: [] }] }],
  ...extra
})
/** O que a tela faz com o histórico carregado (useAppState): padrões por baixo e as listas do arquivo por cima. */
const opened = (d: any) => ({ ...defaults(), ...d, settings: { ...defaults().settings, ...d.settings } })
const kept = (f: string, tag: string) => readdirSync(storeFiles(f).dir).filter((x) => x.includes(tag)).map((x) => join(storeFiles(f).dir, x))

describe('POST-016: estrutura do histórico na abertura', () => {
  test('caso I: principal só com a versão e cópia íntegra → abre a cópia, o principal fica guardado com o motivo', () => {
    const f = fresh(), { bak } = storeFiles(f)
    writeFileSync(f, JSON.stringify({ version: 1 }))
    writeFileSync(bak, JSON.stringify(good('da cópia')))
    const r = loadStore(f, '0.1.5')
    assert.equal(r.source, 'bak')
    assert.equal(r.data.conversations[0].title, 'da cópia')
    assert.equal(r.problem, 'shape')
    assert.ok(r.corruptKept && existsSync(r.corruptKept))
    assert.deepEqual(JSON.parse(readFileSync(r.corruptKept!, 'utf8')), { version: 1 }, 'o original fica intacto')
    assert.equal(isStoreData(opened(r.data)), true, 'a tela abre e consegue gravar o que abriu')
  })

  test('listas com tipo errado (conversa sem painéis, agente nulo) também não substituem a cópia', () => {
    for (const bad of [good('x', { agents: [null] }), good('x', { conversations: [{ id: 'c1' }] }), good('x', { profiles: 'nada' }), good('x', { settings: [] })]) {
      const f = fresh()
      writeFileSync(f, JSON.stringify(bad))
      writeFileSync(storeFiles(f).bak, JSON.stringify(good('da cópia')))
      const r = loadStore(f, '0.1.5')
      assert.deepEqual([r.source, r.problem, r.data.conversations[0].title], ['bak', 'shape', 'da cópia'])
    }
  })

  test('cópia de segurança também sem estrutura: começa vazio e as duas ficam guardadas, mesmo depois de gravar', () => {
    const f = fresh(), { bak } = storeFiles(f)
    writeFileSync(f, JSON.stringify({ version: 1 }))
    writeFileSync(bak, JSON.stringify({ version: 1, agents: 'x' }))
    const r = loadStore(f, '0.1.5')
    assert.deepEqual([r.source, r.data, r.problem], ['none', null, 'shape'])
    assert.ok(r.bakKept && existsSync(r.bakKept))
    const s = new Store(f, '0.1.5')
    s.save(good('nova')); s.save(good('nova 2'))
    assert.deepEqual(JSON.parse(readFileSync(r.bakKept!, 'utf8')), { version: 1, agents: 'x' }, 'a cópia antiga não é sobrescrita pelas gravações')
    assert.deepEqual(JSON.parse(readFileSync(r.corruptKept!, 'utf8')), { version: 1 })
  })

  test('principal ausente e cópia sem estrutura: começa vazio e a cópia fica guardada', () => {
    const f = fresh()
    writeFileSync(storeFiles(f).bak, JSON.stringify({ version: 1 }))
    const r = loadStore(f, '0.1.5')
    assert.deepEqual([r.source, r.data], ['none', null])
    assert.ok(r.bakKept && basename(r.bakKept).startsWith('volitt.bak.'))
  })

  test('versão futura sem estrutura que esta versão abre: guardada ao lado e a cópia íntegra assume', () => {
    const f = fresh()
    writeFileSync(f, JSON.stringify({ version: 2, data: { conversas: [] } }))
    writeFileSync(storeFiles(f).bak, JSON.stringify(good('da cópia')))
    const r = loadStore(f, '0.1.5')
    assert.deepEqual([r.source, r.problem, r.newerFormat], ['bak', 'shape', null])
    assert.equal(kept(f, 'incompativel').length, 1)
  })

  test('controles: formato antigo sem perfis nem configurações abre do principal; versão futura legível abre com cópia; principal ausente usa a cópia', () => {
    const a = fresh()
    const old = good('antiga') as any
    delete old.profiles; delete old.settings; delete old.version
    writeFileSync(a, JSON.stringify(old))
    const ra = loadStore(a, '0.1.5')
    assert.deepEqual([ra.source, ra.problem, ra.data.conversations[0].title], ['main', null, 'antiga'])
    assert.equal(isStoreData(opened(ra.data)), true)

    const b = fresh()
    writeFileSync(b, JSON.stringify(good('futura', { version: 2 })))
    const rb = loadStore(b, '0.1.5')
    assert.deepEqual([rb.source, rb.newerFormat, rb.problem], ['main', 2, null])
    assert.ok(rb.backup && existsSync(rb.backup))

    const c = fresh()
    writeFileSync(storeFiles(c).bak, JSON.stringify(good('só a cópia')))
    const rc = loadStore(c, '0.1.5')
    assert.deepEqual([rc.source, rc.corruptKept, rc.problem], ['bak', null, null])
  })
})
