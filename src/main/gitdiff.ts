// Diff da pasta da implementadora onde não há candidato (SSH, pasta sem foto): o mesmo conteúdo da primeira entrega,
// agora com comandos git fixos montados no processo principal (E3 · T14). Antes, o renderer mandava o texto do
// comando por um canal genérico de shell. Nada passa por git add: o índice do usuário fica como está.
import { statPaths } from '../shared/acceptance'
import type { Connection } from '../shared/types'
import { gitIn } from './candidate'
import { localDir, runShell, shq } from './exec'

/** Diff da pasta: texto para a revisora, o stat, os caminhos alterados e se o git respondeu (ok = dá para observar). */
export interface DiffInfo { ok: boolean; text: string; stat: string; paths: string[] }
/** Um git com argumentos já separados (nunca uma linha de comando vinda de fora). */
export type GitRun = (args: string[]) => Promise<{ code: number | null; stdout: string; stderr?: string }>

const CUT = '…\n'
/** Saída grande: fica o fim, marcado com '…' (como o runShell faz). */
export const tailOut = (s: string, n = 20000) => (s.length > n ? CUT + s.slice(-n) : s)

/** Um diff cortado assim começa no meio de um arquivo, sem o cabeçalho que diz qual é: esse trecho sai e um aviso entra no lugar. */
function dropCutStart(out: string, what: string) {
  if (!out.startsWith(CUT)) return out
  const i = out.indexOf('\ndiff --git ')
  return i < 0 ? `(${what}: grande demais, conteúdo omitido)\n` : `(${what}: grande demais, o início foi omitido)\n${out.slice(i + 1)}`
}

const FAIL: DiffInfo = { ok: false, text: '', stat: '', paths: [] }

/** Lê o diff com um git de argumentos fixos: stat, arquivos novos (ls-files) e o conteúdo, cortado em 6000 caracteres. */
export async function diffFromGit(git: GitRun): Promise<DiffInfo> {
  const stat = await git(['--no-pager', 'diff', '--stat'])
  if (stat.code !== 0) return FAIL
  // Arquivos novos não aparecem no git diff. O conteúdo deles vem do diff --no-index, sem git add.
  const others = await git(['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'])
  // Lista cortada no início: a primeira linha é '…' e a segunda, o pedaço de um nome.
  const listCut = others.stdout.startsWith(CUT)
  const news = others.code === 0 ? others.stdout.split('\n').slice(listCut ? 2 : 0).map((l) => l.replace(/\r$/, '')).filter((l) => l.trim()) : []
  const paths = [...statPaths(stat.stdout), ...news]
  if (!stat.stdout.trim() && !news.length) return { ok: true, text: '', stat: '', paths }
  let diff = stat.stdout.trim() ? dropCutStart((await git(['--no-pager', 'diff'])).stdout, 'diff dos arquivos rastreados') : ''
  for (const f of news.slice(0, 10)) {
    if (diff.length >= 6000) break
    // Nome entre aspas na saída do git tem caractere de controle, aspas ou barra invertida: fica só na lista.
    if (f.startsWith('"')) continue
    diff += (diff && !diff.endsWith('\n') ? '\n' : '') + dropCutStart((await git(['--no-pager', 'diff', '--no-index', '--', '/dev/null', f])).stdout, `arquivo novo ${f}`)
  }
  const listed = news.length ? `Arquivos novos, fora do git:\n${listCut ? ' (… lista cortada no início)\n' : ''}${news.slice(0, 50).map((f) => ` ${f}`).join('\n')}${news.length > 50 ? `\n (… e mais ${news.length - 50})` : ''}` : ''
  return { ok: true, text: `${[stat.stdout.trim(), listed].filter(Boolean).join('\n')}\n\n${diff.slice(0, 6000)}`, stat: stat.stdout.trim(), paths }
}

/** Linha para o sh do servidor SSH: cada argumento entre aspas simples (nome de arquivo nunca vira comando). */
export const sshGitLine = (args: string[]) => ['git', ...args.map(shq)].join(' ')

/** git na pasta: local por execFile (sem shell); SSH com cada argumento entre aspas simples para o sh do servidor. */
export function gitRunFor(c: Connection, cwd: string, timeoutMs = 20000): GitRun {
  if (c.kind === 'ssh') return async (args) => {
    const r = await runShell(c, cwd, sshGitLine(args), timeoutMs)
    return { code: r.code, stdout: r.stdout, stderr: r.stderr }
  }
  // '~' no começo vale a pasta do usuário, como no runShell que este caminho substitui.
  const git = gitIn(localDir(cwd), timeoutMs)
  return async (args) => { const r = await git(args); return { code: r.code, stdout: tailOut(r.out.toString('utf8')), stderr: tailOut(r.err) } }
}

export const collectDiff = (c: Connection, cwd: string) => diffFromGit(gitRunFor(c, cwd)).catch(() => FAIL)
