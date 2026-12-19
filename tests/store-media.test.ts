// Histórico e anexos (E7 · T29). Cobertura: módulos do processo principal com pastas sintéticas (sem Electron).
// - abrir nunca perde o que está em disco: ilegível fica guardado, a cópia de segurança assume, volta de versão e
//   primeira abertura de uma versão nova guardam cópia validada;
// - gravação interrompida preserva o último estado íntegro;
// - medição p50/p95 e recentes da bandeja a partir dos dados em memória;
// - anexos: em uso (também quando compartilhados entre conversas), recentes, sem registro (histórico antigo) e sem
//   uso; a limpeza só leva o que foi confirmado e continua sem uso, e nunca sai da pasta de anexos.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { loadStore, percentile, recentConversations, Store, STORE_VERSION, storeFiles, summarize } from '../src/main/store.ts'
import { cleanMedia, GRACE_MS, mediaSince, referencedMedia, scanMedia } from '../src/main/media.ts'

const root = mkdtempSync(join(tmpdir(), 'volitt-store-teste-'))
after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const fresh = () => { const d = join(root, `d${++n}`); mkdirSync(d); return join(d, 'volitt.json') }
const legacy = (extra: object = {}) => ({
  version: 1, settings: { lang: 'pt' }, connections: [], agents: [], usage: {},
  profiles: [{ id: 'p1', name: 'Antigo', team: [], coordinator: 1, tasks: [{ id: 't1', name: 'Revisar', goal: 'x' }], campoDeOutraVersao: 7 }],
  // REV-007: a tela usa os dois lados de toda conversa; a fixture tem os dois, como os históricos reais.
  conversations: [{ id: 'c1', title: 'Conversa antiga', updatedAt: 1, panes: [{ messages: [{ id: 'm1', from: 'user', parts: [{ k: 'text', text: 'oi' }], ts: 1 }] }, { messages: [] }] }],
  ...extra
})

describe('abrir o histórico', () => {
  test('arquivo normal abre como está; primeira abertura de uma versão nova guarda cópia validada, uma vez', () => {
    const f = fresh()
    writeFileSync(f, JSON.stringify(legacy()))
    const r = loadStore(f, '0.1.6')
    assert.equal(r.source, 'main')
    assert.deepEqual(r.data, legacy())
    assert.equal(r.backup, join(storeFiles(f).dir, 'volitt.antes-0.1.6.json'))
    assert.deepEqual(JSON.parse(readFileSync(r.backup!, 'utf8')), legacy())
    assert.equal(loadStore(f, '0.1.6').backup, null, 'não repete na mesma versão')
  })

  test('ilegível: fica guardado ao lado, a cópia de segurança assume, e a próxima gravação não apaga nada', () => {
    const f = fresh(), { bak } = storeFiles(f)
    writeFileSync(bak, JSON.stringify(legacy()))
    writeFileSync(f, '{"version":1, "conversations": [')
    const r = loadStore(f, '0.1.5')
    assert.equal(r.source, 'bak')
    assert.deepEqual(r.data, legacy())
    assert.ok(r.corruptKept && existsSync(r.corruptKept))
    assert.equal(readFileSync(r.corruptKept!, 'utf8'), '{"version":1, "conversations": [')
    new Store(f, '0.1.5').save(r.data)
    assert.equal(readFileSync(r.corruptKept!, 'utf8'), '{"version":1, "conversations": [', 'o ilegível continua lá')
  })

  test('ilegível e sem cópia: começa vazio, mas o arquivo fica guardado', () => {
    const f = fresh()
    writeFileSync(f, 'lixo')
    const r = loadStore(f, '0.1.5')
    assert.equal(r.data, null)
    assert.equal(r.source, 'none')
    assert.equal(readFileSync(r.corruptKept!, 'utf8'), 'lixo')
    assert.equal(existsSync(f), false, 'saiu do caminho: a gravação seguinte não o sobrescreve')
  })

  test('volta de versão: dados de formato mais novo abrem intactos e ganham cópia antes da primeira gravação', () => {
    const f = fresh()
    const newer = legacy({ version: STORE_VERSION + 1, campoNovo: { x: 1 } })
    writeFileSync(f, JSON.stringify(newer))
    const r = loadStore(f, '0.1.5')
    assert.equal(r.newerFormat, STORE_VERSION + 1)
    assert.deepEqual(r.data, newer, 'campos desconhecidos preservados')
    assert.match(r.backup!, /volitt\.formato-2-.+\.json$/)
    assert.deepEqual(JSON.parse(readFileSync(r.backup!, 'utf8')), newer)
    new Store(f, '0.1.5').save(r.data)
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), newer, 'regravar não descarta o que esta versão não conhece')
  })
})

describe('gravar o histórico', () => {
  test('a gravação anterior vira cópia de segurança e cada gravação é medida', () => {
    const f = fresh(), st = new Store(f, '0.1.5')
    st.save({ ...legacy(), n: 1 })
    st.save({ ...legacy(), n: 2 })
    assert.equal(JSON.parse(readFileSync(f, 'utf8')).n, 2)
    assert.equal(JSON.parse(readFileSync(storeFiles(f).bak, 'utf8')).n, 1)
    const s = st.stats()
    assert.equal(s.count, 2)
    assert.ok(s.bytes > 0 && s.p95 >= s.p50 && s.max >= s.p95)
    assert.deepEqual(s.backups.map((b) => b.name), ['volitt.bak.json'], 'o próprio histórico não aparece como cópia')
    assert.equal(JSON.parse(readFileSync(storeFiles(f).meta, 'utf8')).writtenBy, '0.1.5')
  })

  test('interrupções: escrita pela metade não chega ao principal; parada entre as trocas de nome abre a cópia', () => {
    const f = fresh(), st = new Store(f, '0.1.5'), { tmp, bak } = storeFiles(f)
    st.save({ ...legacy(), n: 1 })
    st.save({ ...legacy(), n: 2 })
    writeFileSync(tmp, '{"version":1,"conv') // processo morreu no meio da escrita do temporário
    assert.equal(loadStore(f, '0.1.5').data.n, 2)
    const circular: any = legacy(); circular.self = circular
    assert.throws(() => st.save(circular))
    assert.equal(JSON.parse(readFileSync(f, 'utf8')).n, 2, 'falha ao serializar não toca no arquivo')
    rmSync(f) // parou depois de mover o atual para a cópia e antes de pôr o novo no lugar
    const r = loadStore(f, '0.1.5')
    assert.equal(r.source, 'bak')
    assert.equal(r.data.n, 1)
    assert.ok(existsSync(bak))
  })

  test('medição: percentis e resumo', () => {
    assert.equal(percentile([], 95), 0)
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5)
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10)
    const s = summarize([{ at: 1, bytes: 10, serializeMs: 1, writeMs: 2 }, { at: 2, bytes: 20, serializeMs: 3, writeMs: 4 }])
    assert.deepEqual([s.count, s.bytes, s.p50, s.p95, s.serializeP95, s.writeP95], [2, 20, 3, 7, 3, 4])
  })

  test('a medição sobrevive ao reinício e é limitada', () => {
    const f = fresh()
    const a = new Store(f, '0.1.5')
    for (let i = 0; i < 230; i++) a.save({ i })
    a.flushMeta()
    assert.equal(new Store(f, '0.1.5').stats().count, 200)
  })
})

describe('bandeja', () => {
  test('recentes vêm dos dados em memória: sem arquivadas, mais recentes primeiro, no máximo 8', () => {
    const convs = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, title: `T${i}`, updatedAt: i, archived: i === 11 }))
    const r = recentConversations({ conversations: [...convs, null, { title: 'sem id' }] })
    assert.equal(r.length, 8)
    assert.deepEqual(r.slice(0, 2), [{ id: 'c10', title: 'T10' }, { id: 'c9', title: 'T9' }])
    assert.deepEqual(recentConversations(null), [])
  })
})

describe('anexos', () => {
  const day = 24 * 3600 * 1000
  const now = Date.UTC(2026, 11, 8)
  function media() {
    const dir = join(root, `anexos${++n}`)
    mkdirSync(dir)
    const file = (name: string, at: number) => { const p = join(dir, name); writeFileSync(p, 'img'); utimesSync(p, at / 1000, at / 1000); return p }
    return { dir, file }
  }
  const store = (convs: { id: string; files?: string[]; text?: string }[]) => ({
    conversations: convs.map((c) => ({ id: c.id, panes: [{ messages: [{ id: 'm', parts: [{ k: 'text', text: c.text ?? '' }], ...(c.files ? { files: c.files } : {}) }] }] }))
  })

  test('acha o caminho em listas de anexos e no meio de textos, com barra normal ou invertida', () => {
    const { dir } = media()
    const refs = referencedMedia({ a: [join(dir, '1-a.png')], b: `Arquivos anexados:\n- ${join(dir, '2-b.png').replace(/\\/g, '/')}\nfim`, c: join(dir, '3-c.png').toUpperCase() }, dir)
    assert.equal(refs.size, 3)
  })

  test('estados: em uso, recente, sem registro (antes do controle) e sem uso', () => {
    const { dir, file } = media()
    const since = now - 10 * day
    const used = file(`${now - 30 * day}-usado.png`, now - 30 * day)
    file(`${now - 1000}-rascunho.png`, now - 1000)
    file(`${now - 20 * day}-antigo.png`, now - 20 * day)
    file(`${now - 3 * day}-solto.png`, now - 3 * day)
    file('sem-prefixo.png', now - 5 * day)
    const s = scanMedia(dir, store([{ id: 'c1', files: [used] }]), { since, now })
    const by = Object.fromEntries(s.files.map((f) => [f.name.replace(/^\d+-/, ''), f.state]))
    assert.deepEqual(by, { 'usado.png': 'em_uso', 'rascunho.png': 'recente', 'antigo.png': 'sem_registro', 'solto.png': 'sem_uso', 'sem-prefixo.png': 'sem_uso' })
    assert.equal(s.totals.sem_uso.n, 2)
  })

  test('mídia compartilhada: continua em uso enquanto uma conversa a citar', () => {
    const { dir, file } = media()
    const shared = file(`${now - 5 * day}-print.png`, now - 5 * day)
    const both = store([{ id: 'c1', files: [shared] }, { id: 'c2', text: `veja ${shared}` }])
    const opts = { since: now - 30 * day, now }
    assert.equal(scanMedia(dir, both, opts).files[0].state, 'em_uso')
    assert.equal(scanMedia(dir, store([{ id: 'c2', text: `veja ${shared}` }]), opts).files[0].state, 'em_uso', 'excluir uma conversa não libera')
    assert.equal(scanMedia(dir, store([{ id: 'c3' }]), opts).files[0].state, 'sem_uso')
  })

  test('limpeza: só o confirmado que continua sem uso, nunca fora da pasta; falha é contada', async () => {
    const { dir, file } = media()
    const opts = { since: now - 30 * day, now }
    const a = file(`${now - 5 * day}-a.png`, now - 5 * day), b = file(`${now - 5 * day}-b.png`, now - 5 * day)
    const c = file(`${now - 5 * day}-c.png`, now - 5 * day), d = file(`${now - 5 * day}-d.png`, now - 5 * day)
    const confirmed = scanMedia(dir, store([]), opts).files.filter((f) => f.state === 'sem_uso').map((f) => f.path)
    assert.equal(confirmed.length, 4)
    const outside = join(root, 'fora.png'); writeFileSync(outside, 'x')
    const trashed: string[] = []
    // Entre a confirmação e a limpeza, b passou a ser usado.
    const r = await cleanMedia(dir, store([{ id: 'c1', files: [b] }]), [a, b, c, outside, join(dir, '..', 'fora.png')], opts,
      async (p) => { if (p === c) throw new Error('em uso pelo Windows'); trashed.push(p); rmSync(p) })
    assert.deepEqual(r.moved, [a])
    assert.deepEqual(r.failed, [c])
    assert.equal(r.kept.length, 3)
    assert.ok(existsSync(b) && existsSync(c) && existsSync(d) && existsSync(outside), 'd não foi confirmado; fora da pasta nunca')
    assert.deepEqual(trashed, [a])
  })

  test('início do controle: gravado na primeira vez e mantido', () => {
    const f = join(root, `reg${++n}`, 'anexos.registro.json')
    assert.equal(mediaSince(f, 1000), 1000)
    assert.equal(mediaSince(f, 5000), 1000)
    assert.ok(GRACE_MS === day)
    assert.equal(readdirSync(join(f, '..')).length, 1)
  })
})
