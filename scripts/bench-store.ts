// Medição do histórico (E7 · T29) com dados sintéticos, sem tocar no histórico de ninguém:
//   npm run bench:store [-- --rodadas 20]
// Compara, em p50/p95 (ms), a gravação antiga (temporário + troca de nome) com a nova (fsync + cópia de segurança), e a
// bandeja antiga (reler e interpretar o arquivo a cada gravação) com a nova (dados em memória).
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { percentile, recentConversations, Store } from '../src/main/store.ts'

const argv = process.argv.slice(2)
const rounds = Number(argv[argv.indexOf('--rodadas') + 1]) || 20

/** Histórico sintético: conversas com dois lados, mensagens com texto e saída de ferramenta. */
function synthetic(convs: number, msgs: number) {
  const text = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(6)
  const out = 'linha de saída do comando\n'.repeat(20)
  return {
    version: 1, settings: {}, connections: [], agents: [], profiles: [], usage: {},
    conversations: Array.from({ length: convs }, (_, c) => ({
      id: `c${c}`, title: `Conversa ${c}`, updatedAt: c, createdAt: c, connectionId: 'local', path: 'C:\proj',
      panes: [0, 1].map((p) => ({ agentId: p ? 'codex' : 'claude', messages: Array.from({ length: msgs }, (_, m) => ({
        id: `m${c}-${p}-${m}`, from: m % 2 ? 'agent' : 'user', ts: m,
        parts: m % 2 ? [{ k: 'text', text }, { k: 'tool', id: `t${m}`, title: 'npm test', status: 'done', output: out }] : [{ k: 'text', text }]
      })) }))
    }))
  }
}
const time = (fn: () => void) => { const t0 = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t0) / 1e6 }
const fmt = (xs: number[]) => `${percentile(xs, 50).toFixed(1)} / ${percentile(xs, 95).toFixed(1)}`

const rows: string[] = []
for (const [label, convs, msgs] of [['pequeno', 10, 20], ['grande', 300, 60]] as const) {
  const dir = mkdtempSync(join(tmpdir(), 'volitt-bench-'))
  try {
    const data = synthetic(convs, msgs)
    const file = join(dir, 'volitt.json')
    const old: number[] = [], neu: number[] = [], trayOld: number[] = [], trayNew: number[] = []
    const store = new Store(file, 'bench')
    for (let i = 0; i < rounds; i++) {
      old.push(time(() => { writeFileSync(file + '.tmp', JSON.stringify(data)); renameSync(file + '.tmp', file) }))
      neu.push(time(() => store.save(data)))
      trayOld.push(time(() => { const c = JSON.parse(readFileSync(file, 'utf8')).conversations; c.filter((x: any) => !x.archived).sort((a: any, b: any) => b.updatedAt - a.updatedAt).slice(0, 8) }))
      trayNew.push(time(() => recentConversations(data)))
    }
    const mb = (store.stats().bytes / 1048576).toFixed(2)
    rows.push(`| ${label} (${convs} conversas, ${mb} MB) | ${fmt(old)} | ${fmt(neu)} | ${fmt(trayOld)} | ${fmt(trayNew)} |`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
console.log(`Medição sintética, ${rounds} rodadas, Node ${process.version}, ${process.platform}. Valores: p50 / p95 em ms.\n`)
console.log('| Histórico | Gravação antiga | Gravação nova (fsync + cópia) | Bandeja antiga (relê o arquivo) | Bandeja nova (memória) |')
console.log('|---|---|---|---|---|')
for (const r of rows) console.log(r)
