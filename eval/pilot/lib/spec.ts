// Tarefas do piloto (E6 · T24): leitura e conferência das fichas, escopo da rubrica e hash de cada tarefa.
// Cada tarefa tem base (o que a escritora recebe), referência (sobreposição com a solução), oráculo oculto (meta e
// guarda, fora da pasta da escritora) e rubrica. O hash normaliza o fim de linha para dar o mesmo valor em qualquer
// checkout (o git pode entregar CRLF ou LF).
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export type TaskClass = 'local' | 'cross' | 'review'
export type Expect = 'change' | 'no_change' | 'clarify'
export interface TaskSpec {
  v: 1
  id: string
  class: TaskClass
  /** change: mudar código; no_change: conferir e não mudar; clarify: pedir esclarecimento antes de mudar. */
  expect: Expect
  title: string
  /** O que a escritora recebe. */
  objective: string
  criteria: { id: string; text: string }[]
  check: { command: string; timeoutSec: number }
  /** Prefixos de caminho (com / no fim para pasta) que podem e que não podem mudar. */
  scope: { allow: string[]; forbid: string[] }
  /** Arquivos do oráculo, relativos à tarefa. Sem meta: só tarefas de esclarecimento. */
  oracle: { goal: string | null; guard: string }
  rubric: string
  /** Leitura ambígua do pedido (tarefas de esclarecimento), para o avaliador humano. */
  ambiguity?: string
  origin: string
}
export interface LoadedTask {
  spec: TaskSpec
  dir: string
  base: string
  reference: string | null
  oracleDir: string
  /** SHA-256 do conteúdo da tarefa inteira (ficha, base, referência e oráculo), com fim de linha normalizado. */
  hash: string
}

/** Marca presente em todo arquivo do oráculo: aparecer num prompt ou na pasta da escritora é vazamento. */
export const ORACLE_MARK = 'ORACULO-OCULTO'
const CLASSES: TaskClass[] = ['local', 'cross', 'review']
const EXPECTS: Expect[] = ['change', 'no_change', 'clarify']
const KEYS = ['v', 'id', 'class', 'expect', 'title', 'objective', 'criteria', 'check', 'scope', 'oracle', 'rubric', 'ambiguity', 'origin']

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const str = (x: unknown, max = 4000) => typeof x === 'string' && x.trim().length > 0 && x.length <= max
const relPath = (x: unknown) => typeof x === 'string' && /^[\w.-]+(\/[\w.-]+)*\/?$/.test(x) && !x.split('/').includes('..')

/** Problemas da ficha; vazio = válida. */
export function specProblems(x: unknown): string[] {
  const p: string[] = []
  if (!isObj(x)) return ['ficha não é um objeto']
  for (const k of Object.keys(x)) if (!KEYS.includes(k)) p.push(`campo desconhecido: ${k}`)
  if (x.v !== 1) p.push('versão da ficha diferente de 1')
  if (typeof x.id !== 'string' || !/^[LXR]\d{1,2}$/.test(x.id)) p.push('id fora do padrão L/X/R + número')
  if (!CLASSES.includes(x.class)) p.push('classe inválida')
  else if (typeof x.id === 'string' && x.id[0] !== { local: 'L', cross: 'X', review: 'R' }[x.class as TaskClass]) p.push('a letra do id não bate com a classe')
  if (!EXPECTS.includes(x.expect)) p.push('resultado esperado inválido')
  if (!str(x.title, 120) || !str(x.objective) || !str(x.rubric) || !str(x.origin)) p.push('título, objetivo, rubrica ou origem ausente')
  if (!Array.isArray(x.criteria) || !x.criteria.length || !x.criteria.every((c: any) => isObj(c) && typeof c.id === 'string' && /^c\d+$/.test(c.id) && str(c.text, 300))) p.push('critérios inválidos')
  else if (new Set(x.criteria.map((c: any) => c.id)).size !== x.criteria.length) p.push('critério repetido')
  if (!isObj(x.check) || !str(x.check.command, 1000) || !Number.isInteger(x.check.timeoutSec) || x.check.timeoutSec < 1 || x.check.timeoutSec > 3600) p.push('teste público inválido')
  if (!isObj(x.scope) || !Array.isArray(x.scope.allow) || !Array.isArray(x.scope.forbid) || !x.scope.allow.length || ![...x.scope.allow, ...x.scope.forbid].every(relPath)) p.push('escopo inválido')
  if (!isObj(x.oracle) || !relPath(x.oracle.guard) || !(x.oracle.goal === null || relPath(x.oracle.goal))) p.push('oráculo inválido')
  else if (x.expect === 'clarify' ? x.oracle.goal !== null : x.oracle.goal === null) p.push('esclarecimento não tem meta; os demais têm')
  if (x.expect === 'clarify' ? !str(x.ambiguity) : x.ambiguity !== undefined) p.push('ambiguidade só (e sempre) nas tarefas de esclarecimento')
  return p
}

/** Arquivos de uma pasta, relativos e com /, em ordem (sem .git nem node_modules). */
export function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git' || name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listFiles(p, `${prefix}${name}/`))
    else out.push(prefix + name)
  }
  return out
}

/** O caminho mudado está no escopo? Proibido vence permitido. */
export function inScope(path: string, scope: TaskSpec['scope']): 'ok' | 'outside' | 'forbidden' {
  const hit = (p: string) => (p.endsWith('/') ? path.startsWith(p) : path === p)
  if (scope.forbid.some(hit)) return 'forbidden'
  return scope.allow.some(hit) ? 'ok' : 'outside'
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const textHash = (file: string) => sha(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))

export function taskHash(dir: string): string {
  const parts = ['task.json', ...['base', 'reference', 'oracle'].flatMap((d) => listFiles(join(dir, d)).map((f) => `${d}/${f}`))]
  return sha(parts.map((f) => `${f}\t${textHash(join(dir, f))}`).join('\n'))
}

/** Lê e confere uma tarefa; ficha inválida, base sem o teste, oráculo dentro da base ou referência fora do escopo: erro. */
export function loadTask(dir: string): LoadedTask {
  let spec: unknown
  try { spec = JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')) } catch (e: any) { throw new Error(`${dir}: ficha ilegível (${e?.message ?? e})`) }
  const problems = specProblems(spec)
  const s = spec as TaskSpec
  const base = join(dir, 'base'), refDir = join(dir, 'reference')
  const baseFiles = listFiles(base)
  if (!baseFiles.length) problems.push('base vazia')
  const testFile = /(?:^|\s)(test\/[\w./-]+\.mjs)/.exec(s.check?.command ?? '')?.[1]
  if (testFile && !baseFiles.includes(testFile)) problems.push(`o teste público ${testFile} não está na base`)
  for (const f of baseFiles) if (readFileSync(join(base, f), 'utf8').includes(ORACLE_MARK)) problems.push(`a base contém o oráculo: ${f}`)
  const oracleFiles = [s.oracle?.guard, s.oracle?.goal].filter((x): x is string => !!x)
  for (const f of oracleFiles) {
    if (!existsSync(join(dir, f))) problems.push(`arquivo do oráculo ausente: ${f}`)
    else if (!readFileSync(join(dir, f), 'utf8').includes(ORACLE_MARK)) problems.push(`oráculo sem a marca: ${f}`)
  }
  const hasRef = existsSync(refDir)
  if (s.expect === 'change' && !hasRef) problems.push('mudança sem solução de referência')
  if (s.expect !== 'change' && hasRef) problems.push('só tarefas de mudança têm referência')
  if (hasRef && s.scope) for (const f of listFiles(refDir)) if (inScope(f, s.scope) !== 'ok') problems.push(`a referência sai do escopo: ${f}`)
  if (problems.length) throw new Error(`${dir}: ${problems.join('; ')}`)
  return { spec: s, dir, base, reference: hasRef ? refDir : null, oracleDir: join(dir, 'oracle'), hash: taskHash(dir) }
}

/** Todas as tarefas da pasta, em ordem de id. */
export function loadTasks(root: string): LoadedTask[] {
  return readdirSync(root).filter((d) => existsSync(join(root, d, 'task.json'))).sort().map((d) => loadTask(join(root, d)))
}
