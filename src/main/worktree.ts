// Branch separada de um lado da conversa (git worktree), com argumentos fixos (E3 · T14). Antes, o comando ia
// como texto para o shell (`git worktree add "<pasta>" -b <branch>`); agora cada parte é um argumento do git.
import { t } from '../shared/i18n'
import type { GitRun } from './gitdiff'

/**
 * Nome de branch aceito: letras, números, '_', '.', '/' e '-', no formato que o git aceita
 * (sem começar com '-' ou '/', sem '..', '//', parte começando com '.', nem terminar em '/', '.' ou '.lock').
 */
export function validBranch(b: unknown): b is string {
  if (typeof b !== 'string' || !b || b.length > 200 || !/^[\w./-]+$/.test(b)) return false
  if (b.startsWith('-') || b.startsWith('/') || b.endsWith('/') || b.endsWith('.') || b.endsWith('.lock')) return false
  return !b.includes('..') && !b.includes('//') && !b.split('/').some((part) => part.startsWith('.'))
}

/** Pasta do worktree: ao lado do repositório, em <repo>-volitt/<branch com '/' trocado por '-'>. */
export function worktreePath(root: string, branch: string) {
  const parent = root.replace(/[\\/][^\\/]+$/, ''), name = root.split(/[\\/]/).pop()
  return `${parent}/${name}-volitt/${branch.replace(/\//g, '-')}`
}

/** Cria a branch nova num worktree próprio. Nada passa por um shell local; no SSH, cada argumento vai entre aspas. */
export async function addWorktree(git: GitRun, branch: string): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  if (!validBranch(branch)) return { ok: false, error: t('Nome de branch inválido.') }
  const top = await git(['rev-parse', '--show-toplevel'])
  const root = top.stdout.replace(/^…\n/, '').trim().split('\n').pop()?.trim()
  if (top.code !== 0 || !root) return { ok: false, error: t('Esta pasta não é um repositório git.') }
  const path = worktreePath(root, branch)
  const r = await git(['worktree', 'add', '-b', branch, '--', path])
  if (r.code !== 0) return { ok: false, error: `${r.stderr ?? ''}\n${r.stdout}`.trim().split('\n').pop()?.trim() || t('git worktree falhou.') }
  return { ok: true, path }
}
