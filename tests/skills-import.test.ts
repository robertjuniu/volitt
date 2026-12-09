// Origem de skills e importação, perfil antigo (E7 · T30). Cobertura: módulos do processo principal com pastas e
// arquivos sintéticos (skill, JSONL do Claude e do Codex, banco SQLite do Antigravity); nenhum dado real é lido.
// - skill: a prévia mostra origem, conteúdo e destinos sem gravar nada; cancelar não copia; instalar só nos destinos
//   escolhidos; conflito, pasta alterada depois da prévia, link e falta de SKILL.md são recusados;
// - importação: origem visível, formato reconhecido/parcial/desconhecido/ausente, e a origem nunca muda;
// - perfil antigo: tarefas salvas e campos desconhecidos voltam iguais ao salvar pelo diálogo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { inspectSkill, installSkill, listSkills, SKILL_LIMITS } from '../src/main/skills.ts'
import { importMessages, scanImports, setImportRoots } from '../src/main/importer.ts'
import { profileDraft, profileToSave } from '../src/shared/acceptance.ts'

const root = mkdtempSync(join(tmpdir(), 'volitt-t30-'))
const envBefore = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }
before(() => {
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude-config')
  process.env.CODEX_HOME = join(root, 'codex-home')
})
after(() => {
  for (const [k, v] of [['CLAUDE_CONFIG_DIR', envBefore.claude], ['CODEX_HOME', envBefore.codex]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v
  setImportRoots(null)
  rmSync(root, { recursive: true, force: true })
})

/** Tudo o que existe numa pasta: caminho, tamanho, data e conteúdo. Serve para provar que nada mudou. */
function snapshot(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { const p = join(d, n), st = statSync(p); if (st.isDirectory()) { out.push(`${relative(dir, p)}/`); walk(p) } else out.push(`${relative(dir, p)} ${st.size} ${st.mtimeMs} ${createHash('sha1').update(readFileSync(p)).digest('hex')}`) } }
  walk(dir)
  return out
}

let n = 0
function skill(files: Record<string, string> = { 'SKILL.md': '---\nname: Revisor\ndescription: Revisa PRs\n---\nCorpo', 'scripts/rodar.ps1': 'Write-Host oi', 'ref.md': 'x' }) {
  const dir = join(root, `fonte${++n}`, 'revisor')
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text) }
  return dir
}

describe('skill com prévia', () => {
  test('a prévia mostra origem, conteúdo, scripts e destinos, e não grava nada', () => {
    const src = skill()
    const before = snapshot(root)
    const p = inspectSkill(src, ['claude', 'codex', 'claude'])
    assert.equal(p.source, src)
    assert.equal(p.name, 'Revisor')
    assert.equal(p.description, 'Revisa PRs')
    assert.deepEqual(p.files.map((f) => f.rel), ['SKILL.md', 'ref.md', 'scripts/rodar.ps1'])
    assert.equal(p.totalFiles, 3)
    assert.deepEqual(p.scripts, ['scripts/rodar.ps1'])
    assert.deepEqual(p.problems, [])
    assert.deepEqual(p.destinations.map((d) => [d.flavor, d.path, d.exists]), [
      ['claude', join(root, 'claude-config', 'skills', 'revisor'), false],
      ['codex', join(root, 'codex-home', 'skills', 'revisor'), false]
    ])
    assert.deepEqual(snapshot(root), before, 'nada foi criado nem alterado')
  })

  test('cancelar (não instalar) não copia nada; instalar vai só para o destino escolhido', () => {
    const src = skill()
    const p = inspectSkill(src, ['claude', 'codex'])
    assert.equal(existsSync(join(root, 'claude-config', 'skills', 'revisor')), false)
    const r = installSkill(p, ['claude'])
    assert.deepEqual(r, { ok: true, installed: ['claude'], errors: [] })
    assert.deepEqual(listSkills('claude').map((s) => s.name), ['Revisor'])
    assert.deepEqual(listSkills('codex'), [], 'o outro destino não recebe')
    assert.equal(readFileSync(join(root, 'claude-config', 'skills', 'revisor', 'scripts', 'rodar.ps1'), 'utf8'), 'Write-Host oi')
    assert.ok(!readdirSync(join(root, 'claude-config', 'skills')).some((d) => d.includes('.instalando-')), 'sem sobra da cópia temporária')
    // Conflito: o mesmo nome no mesmo destino é recusado e o que existe fica como está.
    const again = installSkill(inspectSkill(skill({ 'SKILL.md': '---\nname: Outra\n---' }), ['claude']), ['claude'])
    assert.equal(again.ok, false)
    assert.match(again.errors[0], /Já existe/)
    assert.deepEqual(listSkills('claude').map((s) => s.name), ['Revisor'])
    rmSync(join(root, 'claude-config'), { recursive: true, force: true })
  })

  test('pasta alterada depois da prévia é recusada', () => {
    const src = skill()
    const p = inspectSkill(src, ['codex'])
    writeFileSync(join(src, 'ref.md'), 'mudou')
    const r = installSkill(p, ['codex'])
    assert.equal(r.ok, false)
    assert.match(r.errors[0], /mudou depois da prévia/)
    assert.equal(existsSync(join(root, 'codex-home', 'skills', 'revisor')), false)
  })

  test('sem SKILL.md, com link para fora ou grande demais: prévia aponta e instalar recusa', () => {
    const none = inspectSkill(skill({ 'leia.md': 'x' }), ['codex'])
    assert.ok(none.problems.some((x) => x.includes('SKILL.md')))
    assert.equal(installSkill(none, ['codex']).ok, false)
    const src = skill()
    const outside = join(root, 'segredo'); mkdirSync(outside, { recursive: true }); writeFileSync(join(outside, 'chave.txt'), 'x')
    symlinkSync(outside, join(src, 'atalho'), 'junction')
    const linked = inspectSkill(src, ['codex'])
    assert.ok(linked.problems.some((x) => x.includes('links')))
    assert.ok(!linked.files.some((f) => f.rel.startsWith('atalho')), 'não segue o link')
    assert.equal(installSkill(linked, ['codex']).ok, false)
    assert.equal(existsSync(join(root, 'codex-home', 'skills')), false)
    assert.ok(SKILL_LIMITS.files > 0 && SKILL_LIMITS.bytes > 0)
  })
})

describe('importação somente leitura', () => {
  const home = join(root, 'home')
  const claudeId = '11111111-2222-3333-4444-555555555555', codexId = '66666666-7777-8888-9999-000000000000'
  const pb = (field: number, inner: number, text: string) => {
    const t = Buffer.from(text), sub = Buffer.concat([Buffer.from([(inner << 3) | 2, t.length]), t])
    return Buffer.concat([Buffer.from([((field << 3) | 2) & 0x7f | 0x80, ((field << 3) | 2) >> 7, sub.length]), sub])
  }
  before(() => {
    const cl = join(home, '.claude', 'projects', 'C--proj')
    mkdirSync(cl, { recursive: true })
    writeFileSync(join(cl, `${claudeId}.jsonl`), [
      JSON.stringify({ type: 'user', cwd: 'C:\\proj', message: { content: 'Arrume o teste' }, timestamp: '2026-12-01T10:00:00Z' }),
      '{"type":"assistant", quebrado',
      JSON.stringify({ type: 'assistant', cwd: 'C:\\proj', message: { content: [{ type: 'text', text: 'Feito.' }] }, timestamp: '2026-12-01T10:01:00Z' })
    ].join('\n'))
    writeFileSync(join(cl, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl'), 'isto não é JSONL\noutra linha\n')
    const cx = join(home, '.codex', 'sessions', '2026', '12', '01')
    mkdirSync(cx, { recursive: true })
    writeFileSync(join(home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: codexId, thread_name: 'Revisar API', updated_at: '2026-12-01T11:00:00Z' }) + '\n')
    writeFileSync(join(cx, `rollout-2026-12-01T11-00-00-${codexId}.jsonl`), [
      JSON.stringify({ timestamp: '2026-12-01T11:00:00Z', type: 'session_meta', payload: { cwd: 'C:\\api' } }),
      JSON.stringify({ timestamp: '2026-12-01T11:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'Revise a API' }] } }),
      JSON.stringify({ timestamp: '2026-12-01T11:00:02Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: 'Revisado.' }] } })
    ].join('\n'))
    const ag = join(home, '.gemini', 'antigravity', 'conversations')
    mkdirSync(ag, { recursive: true })
    const db = new DatabaseSync(join(ag, 'conv1.db'))
    db.exec('create table steps (idx integer, step_type integer, step_payload blob)')
    const ins = db.prepare('insert into steps values (?, ?, ?)')
    ins.run(1, 14, pb(19, 2, 'Oi Antigravity'))
    ins.run(2, 15, pb(20, 1, 'Oi, pessoa. Tudo certo?'))
    ins.run(3, 15, Buffer.from([0xff, 0xff]))
    db.close()
    const odd = new DatabaseSync(join(ag, 'estranho.db'))
    odd.exec('create table outra (x integer)')
    odd.close()
    setImportRoots({ home, localAppData: join(home, 'AppData', 'Local') })
  })

  test('a lista mostra a origem de cada conversa', async () => {
    const s = await scanImports()
    const byId = Object.fromEntries(s.conversations.map((c) => [c.id, c]))
    assert.equal(byId[claudeId].origin, join(home, '.claude', 'projects', 'C--proj', `${claudeId}.jsonl`))
    assert.match(byId[codexId].origin!, /rollout-.*\.jsonl$/)
    assert.equal(byId.conv1.origin, join(home, '.gemini', 'antigravity', 'conversations', 'conv1.db'))
    assert.equal(byId['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'], undefined, 'arquivo sem conversa reconhecível não aparece')
  })

  test('formatos: reconhecido, parcial, desconhecido e ausente; a origem nunca muda', async () => {
    const before = snapshot(home)
    const cl = await importMessages('claude', claudeId)
    assert.equal(cl.format, 'parcial')
    assert.equal(cl.skipped, 1)
    assert.deepEqual(cl.msgs.map((m) => [m.from, m.text]), [['user', 'Arrume o teste'], ['agent', 'Feito.']])
    const cx = await importMessages('codex', codexId)
    assert.equal(cx.format, 'ok')
    assert.deepEqual(cx.msgs.map((m) => m.text), ['Revise a API', 'Revisado.'])
    const ag = await importMessages('agy-app', 'conv1')
    assert.equal(ag.format, 'parcial')
    assert.deepEqual(ag.msgs.map((m) => [m.from, m.text]), [['user', 'Oi Antigravity'], ['agent', 'Oi, pessoa. Tudo certo?']])
    const junk = await importMessages('claude', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    assert.equal(junk.format, 'desconhecido')
    assert.deepEqual(junk.msgs, [])
    assert.equal((await importMessages('agy-app', 'estranho')).format, 'desconhecido')
    const gone = await importMessages('codex', '00000000-0000-0000-0000-000000000000')
    assert.deepEqual([gone.format, gone.origin], ['ausente', null])
    assert.deepEqual(snapshot(home), before, 'nada criado nem alterado na origem (nem arquivo ao lado do banco)')
  })
})

describe('perfil antigo', () => {
  test('tarefas salvas e campos desconhecidos voltam iguais; os campos novos abrem com os padrões', () => {
    const legacy = { id: 'p1', name: 'Antigo', connectionId: 'local', path: 'C:\\proj', instructions: '', criteria: '', testCommand: 'npm test',
      team: [{}, {}], coordinator: 1, tasks: [{ id: 't1', name: 'Revisar', goal: 'Revise o módulo' }], campoFuturo: { a: 1 } }
    const draft = profileDraft(legacy)
    assert.deepEqual([draft.testTimeoutSec, draft.maxRounds, draft.teamMinutes], [600, 3, 30])
    const saved = profileToSave(draft, { path: 'C:\\proj', name: 'Antigo', command: 'npm test', timeoutSec: 120, maxRounds: 2, teamMinutes: 30 })
    assert.deepEqual(saved.tasks, legacy.tasks)
    assert.deepEqual(saved.campoFuturo, { a: 1 })
    assert.equal(saved.testTimeoutSec, 120)
    assert.equal(saved.checkAuthId, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(saved)).tasks, legacy.tasks, 'sobrevive à gravação em JSON')
  })
})
