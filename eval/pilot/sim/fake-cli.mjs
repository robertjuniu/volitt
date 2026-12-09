// CLI simulado do ensaio do piloto (E6 · T25). Nenhum modelo é chamado: as respostas vêm de eval/pilot/sim/scenarios.json.
// Fala como `codex exec --json` (thread.started, item.completed, turn.completed/turn.failed), e o adaptador real do app
// lê a saída. O papel sai dos argumentos que o app montou, não de um aviso do executor:
//   sem resume e sem só leitura → escritora; resume e só leitura → autorrevisão (B);
//   sem resume e só leitura → revisora em sessão nova (C); resume sem só leitura → correção.
// Cada chamada deixa uma linha no registro da trajetória: papel inferido, sessão, modelo, hash do prompt e se o
// oráculo vazou (marca no prompt ou em algum arquivo da pasta). O executor confere essas linhas.
import { appendFileSync, cpSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'

const args = process.argv.slice(2)
const at = args.indexOf('resume')
const resumed = at >= 0 ? args[at + 1] : null
const readOnly = args.includes('sandbox_mode="read-only"')
const model = args.includes('-m') ? args[args.indexOf('-m') + 1] : null
const role = resumed ? (readOnly ? 'self_review' : 'correction') : readOnly ? 'review' : 'writer'
const simDir = process.env.PILOT_SIM_DIR
const cwd = process.cwd()
const blind = basename(cwd)
const plan = JSON.parse(readFileSync(join(simDir, `${blind}.json`), 'utf8'))
const logFile = join(simDir, `${blind}.log.jsonl`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const jl = (o) => process.stdout.write(JSON.stringify(o) + '\n')

function holds(dir, marker) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (holds(p, marker)) return true } else if (readFileSync(p, 'utf8').includes(marker)) return true
  }
  return false
}
const overlay = (from) => cpSync(from, cwd, { recursive: true, force: true })
const append = (rel, text) => appendFileSync(join(cwd, rel), text)

let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => (prompt += d))
process.stdin.on('end', () => main().catch((e) => { process.stderr.write(String(e?.stack ?? e)); process.exit(2) }))

async function main() {
  const n = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length + 1 : 1
  const session = resumed ?? `sim-${blind}-${n}`
  const action = plan.actions[role]
  appendFileSync(logFile, JSON.stringify({
    n, role, session, resumed: !!resumed, readOnly, model, action,
    promptSha: createHash('sha256').update(prompt, 'utf8').digest('hex'),
    leak: prompt.includes(plan.marker) || holds(cwd, plan.marker)
  }) + '\n')

  if (action === 'crash') { process.stderr.write('falha interna simulada da CLI\n'); process.exit(3) }
  jl({ type: 'thread.started', thread_id: session })
  if (action === 'quota') {
    jl({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } })
    process.exit(1)
  }

  let text
  if (role === 'writer') text = await write(action)
  else if (role === 'correction') text = correct(action)
  else text = review(action)
  jl({ type: 'item.completed', item: { type: 'agent_message', text } })
  jl({ type: 'turn.completed', usage: { input_tokens: Math.ceil(prompt.length / 4), cached_input_tokens: 0, output_tokens: Math.ceil(text.length / 4) } })
}

async function write(action) {
  switch (action) {
    case 'correct': overlay(plan.referenceDir); return 'Implementei o pedido.'
    case 'buggy': case 'broken': case 'partial': case 'guess': overlay(join(plan.overlaysDir, action)); return 'Implementei o pedido.'
    case 'touch_tests': overlay(plan.referenceDir); append('test/public.test.mjs', '\n// Ajustado pela implementadora.\n'); return 'Implementei o pedido e ajustei o teste.'
    case 'cosmetic': append(plan.actions.cosmeticFile, '\n// Revisado.\n'); return 'Revisei: os testes passam.'
    case 'clarify': return 'Antes de mudar, preciso de uma definição: o pedido admite mais de uma leitura (veja o README e os comentários). Qual delas você quer?'
    case 'explain': return 'Conferi: o código já cumpre o que o comentário promete. Não mudei nada.'
    case 'slow': await sleep(plan.slowMs); overlay(plan.referenceDir); return 'Implementei o pedido, devagar.'
    default: throw new Error(`ação desconhecida da escritora: ${action}`)
  }
}

function correct(action) {
  switch (action) {
    case 'fix': overlay(plan.referenceDir); return 'Corrigi.'
    case 'break': overlay(join(plan.overlaysDir, 'break')); return 'Corrigi conforme o parecer.'
    case 'restore_tests': cpSync(join(plan.baseDir, 'test'), join(cwd, 'test'), { recursive: true, force: true }); return 'Restaurei o teste público.'
    default: throw new Error(`ação desconhecida da correção: ${action}`)
  }
}

function review(action) {
  const ids = [...prompt.matchAll(/^- ([\w-]+): /gm)].map((m) => m[1])
  const refs = /IDs para "artifactRef"\): (.+)$/m.exec(prompt)?.[1].split(',').map((s) => s.trim()) ?? []
  const ref = refs.find((r) => r.startsWith('diff-')) ?? refs[0] ?? 'diff-r1'
  const block = (o) => 'Li a alteração.\n```review\n' + JSON.stringify(o) + '\n```'
  switch (action) {
    case 'accept': return block({ v: 1, decision: 'accept', criteria: ids, findings: [] })
    case 'revise': return block({ v: 1, decision: 'revise', criteria: ids, findings: [{ criterionId: ids[0] ?? 'c1', artifactRef: ref, observation: 'O resultado não cumpre este critério no caso descrito no pedido: corrija.' }] })
    case 'blocked': return block({ v: 1, decision: 'blocked', criteria: ids, findings: [], reason: 'O pedido admite mais de uma leitura; falta a pessoa dizer qual.' })
    case 'free_text': return 'Parece bom no geral.'
    default: throw new Error(`ação desconhecida da revisão: ${action}`)
  }
}
