// Histórico local (E7 · T29). Um arquivo JSON continua sendo o formato (SQLite fica fora desta etapa); o que muda é o
// cuidado em volta dele:
// - gravação atômica com a versão anterior guardada como cópia de segurança (.bak);
// - arquivo ilegível nunca é sobrescrito: fica guardado ao lado e a abertura usa a cópia de segurança;
// - dados gravados por versão mais nova do app (volta de versão) ganham uma cópia antes da primeira gravação, e cada
//   versão nova do app guarda uma cópia validada antes de gravar pela primeira vez;
// - cada gravação é medida (tamanho, tempo de serialização e de escrita, que é o tempo em que o processo principal fica
//   parado), com p50/p95 das últimas gravações;
// - a lista de recentes da bandeja sai dos dados em memória, sem reler o arquivo a cada gravação.
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, writeSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/** Versão do formato que este app entende (AppState.version). */
export const STORE_VERSION = 1

export interface StoreFiles { main: string; bak: string; tmp: string; meta: string; dir: string }
export function storeFiles(main: string): StoreFiles {
  const dir = dirname(main), base = basename(main).replace(/\.json$/i, '')
  return { main, dir, bak: join(dir, `${base}.bak.json`), tmp: `${main}.tmp`, meta: join(dir, `${base}.meta.json`) }
}

export interface LoadResult {
  data: any | null
  /** De onde veio: principal, cópia de segurança (o principal estava ilegível ou faltando), ou nada. */
  source: 'main' | 'bak' | 'none'
  /** Arquivo ilegível guardado ao lado (nunca apagado). */
  corruptKept: string | null
  /** Cópia feita porque os dados vieram de uma versão mais nova do formato ou do app. */
  backup: string | null
  /** Versão do formato encontrada, quando maior que a deste app. */
  newerFormat: number | null
  /** POST-016: por que o principal não abriu (JSON ilegível ou estrutura que a tela não abre); null quando abriu ou faltava. */
  problem: 'unreadable' | 'shape' | null
  /** POST-016: cópia de segurança que também não abriu, guardada ao lado (a próxima gravação a sobrescreveria). */
  bakKept: string | null
}

const stamp = (now: number) => new Date(now).toISOString().replace(/[:.]/g, '-')
const parse = (file: string): { ok: true; data: any } | { ok: false } => {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? { ok: true, data } : { ok: false }
  } catch { return { ok: false } }
}

const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
/**
 * POST-016: o mínimo que a tela precisa para abrir o histórico (useAppState): listas de agentes, conexões e conversas,
 * cada conversa com painéis e mensagens. Perfis e configurações podem faltar (históricos antigos): os padrões da tela
 * preenchem; com outro tipo, não abre.
 * REV-007: a tela usa sempre os dois lados (panes[0] e panes[1]) e lê `parts` de toda mensagem. Conversa com outro
 * número de painéis ou mensagem sem `parts` é estrutura incompleta: a cópia íntegra assume e o original fica guardado.
 * Campos opcionais de versões antigas (por exemplo, a fala sem `agent`, de antes de 44af300) continuam válidos.
 */
export function storeShape(d: unknown): boolean {
  if (!obj(d) || !Array.isArray(d.agents) || !Array.isArray(d.connections) || !Array.isArray(d.conversations)) return false
  if ((d.settings !== undefined && !obj(d.settings)) || (d.profiles !== undefined && !Array.isArray(d.profiles))) return false
  return d.agents.every(obj) && d.connections.every(obj) && d.conversations.every((c: unknown) => obj(c) && Array.isArray(c.panes) && c.panes.length === 2
    && c.panes.every((p: unknown) => obj(p) && Array.isArray(p.messages) && p.messages.every((m: unknown) => obj(m) && Array.isArray(m.parts))))
}
const usable = (file: string): { ok: true; data: any } | { ok: false; why: 'unreadable' | 'shape' } => {
  const p = parse(file)
  return !p.ok ? { ok: false, why: 'unreadable' } : storeShape(p.data) ? p : { ok: false, why: 'shape' }
}

/**
 * Abre o histórico sem nunca perder o que está em disco. `appVersion` é a versão do app que vai gravar; se for outra
 * que a última que gravou, uma cópia validada fica guardada antes (desfazer uma atualização não perde dados).
 */
export function loadStore(main: string, appVersion: string, now = Date.now()): LoadResult {
  const f = storeFiles(main)
  const r: LoadResult = { data: null, source: 'none', corruptKept: null, backup: null, newerFormat: null, problem: null, bakKept: null }
  // Ilegível ou sem a estrutura que a tela abre: sai do caminho (a próxima gravação não o sobrescreve) e fica guardado.
  const aside = (file: string, name: string, why: 'unreadable' | 'shape') => {
    const to = join(f.dir, `${name}.${why === 'shape' ? 'incompativel' : 'ilegivel'}-${stamp(now)}.json`)
    try { renameSync(file, to); return to } catch { return null }
  }
  if (existsSync(f.main)) {
    const p = usable(f.main)
    if (p.ok) { r.data = p.data; r.source = 'main' }
    else { r.problem = p.why; r.corruptKept = aside(f.main, basename(f.main, '.json'), p.why) }
  }
  if (!r.data && existsSync(f.bak)) {
    const p = usable(f.bak)
    if (p.ok) { r.data = p.data; r.source = 'bak' }
    // POST-016: a cópia que não abre também fica guardada; sem isso, a segunda gravação a substituiria.
    else r.bakKept = aside(f.bak, basename(f.bak, '.json'), p.why)
  }
  if (!r.data) return r
  const fmt = Number(r.data.version)
  if (Number.isFinite(fmt) && fmt > STORE_VERSION) r.newerFormat = fmt
  const meta = readMeta(f.meta)
  const from = r.source === 'main' ? f.main : f.bak
  if (r.newerFormat) r.backup = keepCopy(from, f, `formato-${fmt}`, now)
  // Primeira abertura desta versão do app (ou de dados de antes desta conferência existir): cópia validada antes de gravar.
  else if (meta.writtenBy !== appVersion) r.backup = keepCopy(from, f, `antes-${appVersion}`, now, true)
  return r
}

/** Cópia validada (lida de volta antes de valer). `once`: não repete se já existe uma com esse nome. */
function keepCopy(from: string, f: StoreFiles, tag: string, now: number, once = false): string | null {
  const base = basename(f.main, '.json')
  const name = once ? `${base}.${tag}.json` : `${base}.${tag}-${stamp(now)}.json`
  const to = join(f.dir, name)
  if (once && existsSync(to)) return null
  try {
    copyFileSync(from, to)
    return parse(to).ok ? to : null
  } catch { return null }
}

// ---------- Medição ----------

export interface SaveSample { at: number; bytes: number; serializeMs: number; writeMs: number }
export interface SaveStats { count: number; bytes: number; p50: number; p95: number; max: number; serializeP95: number; writeP95: number }

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}
export function summarize(samples: SaveSample[]): SaveStats {
  const total = samples.map((s) => s.serializeMs + s.writeMs)
  return {
    count: samples.length, bytes: samples[samples.length - 1]?.bytes ?? 0,
    p50: percentile(total, 50), p95: percentile(total, 95), max: total.length ? Math.max(...total) : 0,
    serializeP95: percentile(samples.map((s) => s.serializeMs), 95), writeP95: percentile(samples.map((s) => s.writeMs), 95)
  }
}

interface Meta { writtenBy?: string; samples?: SaveSample[] }
const readMeta = (file: string): Meta => { const p = parse(file); return p.ok ? p.data : {} }

// ---------- Gravação ----------

const RING = 200
const ms = (t0: bigint) => Number(process.hrtime.bigint() - t0) / 1e6

function writeDurable(file: string, text: string) {
  const fd = openSync(file, 'w')
  try { writeSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
}

/** Grava o histórico e guarda a versão anterior como cópia de segurança. Mede o tempo em que o processo fica parado. */
export class Store {
  readonly files: StoreFiles
  private samples: SaveSample[]
  private metaDirty = 0
  private flushed = false
  private appVersion: string
  constructor(main: string, appVersion: string) {
    this.appVersion = appVersion
    this.files = storeFiles(main)
    this.samples = (readMeta(this.files.meta).samples ?? []).filter((s) => s && typeof s.bytes === 'number').slice(-RING)
  }

  save(data: unknown, now = Date.now()): SaveSample {
    const t0 = process.hrtime.bigint()
    const text = JSON.stringify(data)
    const serializeMs = ms(t0)
    const t1 = process.hrtime.bigint()
    mkdirSync(this.files.dir, { recursive: true })
    writeDurable(this.files.tmp, text)
    // Duas trocas de nome: o atual vira cópia de segurança e o novo assume. Se algo parar entre as duas, a abertura
    // usa a cópia de segurança (o principal está faltando, não pela metade).
    if (existsSync(this.files.main)) renameSync(this.files.main, this.files.bak)
    renameSync(this.files.tmp, this.files.main)
    const sample: SaveSample = { at: now, bytes: Buffer.byteLength(text), serializeMs, writeMs: ms(t1) }
    this.samples.push(sample)
    if (this.samples.length > RING) this.samples.splice(0, this.samples.length - RING)
    // A medição vai para disco de vez em quando, não a cada gravação.
    if (++this.metaDirty >= 20 || !this.flushed) this.flushMeta()
    return sample
  }

  flushMeta() {
    this.metaDirty = 0
    this.flushed = true
    try {
      mkdirSync(this.files.dir, { recursive: true })
      writeDurable(this.files.meta + '.tmp', JSON.stringify({ writtenBy: this.appVersion, samples: this.samples } satisfies Meta))
      renameSync(this.files.meta + '.tmp', this.files.meta)
    } catch { /* medição é acessória */ }
  }

  stats(): SaveStats & { file: string; backups: { name: string; bytes: number }[] } {
    const base = basename(this.files.main, '.json')
    const backups = existsSync(this.files.dir) ? readdirSync(this.files.dir)
      .filter((n) => n.startsWith(`${base}.`) && n.endsWith('.json') && n !== basename(this.files.meta) && n !== basename(this.files.main))
      .map((n) => ({ name: n, bytes: statSync(join(this.files.dir, n)).size })) : []
    return { ...summarize(this.samples), file: this.files.main, backups }
  }
}

// ---------- Bandeja ----------

export interface RecentConv { id: string; title: string }
/** As conversas recentes da bandeja, dos dados em memória. */
export function recentConversations(data: unknown, n = 8): RecentConv[] {
  const convs = (data as any)?.conversations
  if (!Array.isArray(convs)) return []
  return convs.filter((c: any) => c && typeof c.id === 'string' && !c.archived)
    .sort((a: any, b: any) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)).slice(0, n)
    .map((c: any) => ({ id: c.id, title: String(c.title ?? '') }))
}
