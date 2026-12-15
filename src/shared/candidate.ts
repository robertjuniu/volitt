// Candidato da tarefa (E2): o que a tarefa mudou na pasta, identificado pelo conteúdo e não por contagem ou nome.
// Tipos compartilhados entre o processo principal (que lê o git e os arquivos) e a interface (que decide e mostra).

/** Arquivo diferente da base, com o digest do conteúdo na pasta. Sem `sha`: apagado. */
export interface FileEntry {
  path: string
  sha?: string
  size?: number
  binary?: boolean
}

/** Foto da pasta antes do despacho: base (HEAD ou árvore nascente), índice e mudanças que já existiam. */
export interface Snapshot {
  v: 1
  ok: boolean
  error?: 'not_found' | 'not_git' | 'git_error'
  detail?: string
  /** Raiz canônica do repositório (caminho real). */
  root?: string
  /** Commit da base; null = repositório sem commits (árvore nascente). */
  head: string | null
  /** O que serve de base ao diff: o commit ou a árvore vazia. */
  base?: string
  branch?: string
  /** Digest do índice (`git ls-files -s`), sem gravar nada nele. */
  index?: string
  /** Mudanças que já existiam antes da tarefa (preexistência), com o digest de cada uma. */
  dirty: FileEntry[]
  /** false: lista cortada no limite de arquivos ou conteúdo que não deu para ler. */
  complete: boolean
  at: number
}

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'restored'

export interface ChangedFile {
  path: string
  status: ChangeStatus
  /** Caminho anterior de um renome (mesmo conteúdo). */
  from?: string
  sha?: string
  size?: number
  binary?: boolean
  /** Já estava diferente da base antes da tarefa, e a tarefa mexeu nele. */
  overlap?: boolean
}

/**
 * Atribuição do candidato à tarefa:
 * ok = tudo o que mudou desde a base é da tarefa; overlap = a tarefa mexeu numa mudança que já existia;
 * concurrent = o HEAD saiu da linha da base (troca de branch, reset); none = captura incompleta.
 */
export type Attribution = 'ok' | 'overlap' | 'concurrent' | 'none'

/** Resumo guardado na tarefa (sem o texto do diff, que só vai para a revisora). */
export interface CandidateSummary {
  v: 1
  ok: boolean
  error?: Snapshot['error'] | 'base_invalid'
  detail?: string
  complete: boolean
  attribution: Attribution
  files: ChangedFile[]
  /** Total de arquivos quando a lista guardada foi encurtada (o digest cobre todos). */
  fileCount?: number
  /** Mudanças anteriores à tarefa que ela não tocou (ficam fora do candidato). */
  preexisting: number
  head: string | null
  headMoved: boolean
  /** Commits novos desde a base (HEAD descendente). */
  commits?: number
  indexChanged: boolean
  /** sha256 de caminho → conteúdo de cada arquivo do candidato. Mesmo digest = mesmo conteúdo. */
  digest: string
  at: number
  /**
   * POST-006: a foto de antes da tarefa ficou incompleta (o motivo). Um arquivo que estava fora dela pode ter mudado ou
   * sido apagado sem aparecer aqui: o candidato fica incompleto (complete=false). Ausente: a foto estava completa.
   */
  baseGap?: string
  /**
   * POST-006: o que o diff desta versão não mostra. files = arquivos com o conteúdo cortado ou não lido; cut = o diff
   * inteiro passou do limite e foi cortado. Fica no resumo da tarefa (o texto do diff não fica). Ausente: diff inteiro.
   */
  diffOmitted?: { files: string[]; cut: boolean }
}

export interface Candidate extends CandidateSummary {
  /** Lista curta ("A caminho") para a revisora e o cartão. */
  stat: string
  /** Diff textual do candidato, para a revisora (cortado com marca). */
  diff: string
  diffTruncated: boolean
}

/** Arquivos guardados na tarefa (o digest e a contagem cobrem todos). */
export const SUMMARY_FILES = 200

/** Resumo para guardar na tarefa: tira o texto do diff (conteúdo cru não vai para o estado salvo). */
export function summarize(c: Candidate): CandidateSummary {
  const { stat: _s, diff: _d, diffTruncated: _t, ...rest } = c
  // As marcas de cobertura (baseGap, diffOmitted) ficam: o cartão diz o que faltou mesmo sem o texto do diff.
  return rest.files.length > SUMMARY_FILES ? { ...rest, files: rest.files.slice(0, SUMMARY_FILES), fileCount: rest.files.length } : rest
}

/** Caminhos do candidato, incluindo a origem de um renome (para achar arquivos de teste mexidos). */
export const candidatePaths = (c: Pick<CandidateSummary, 'files'>) => c.files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path]))

const STATUS_MARK: Record<ChangeStatus, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', restored: 'M' }
/** Uma linha: "A src/x.ts", "R a.ts → b.ts", com a marca de binário (o cartão passa a traduzida). */
export const statLine = (f: ChangedFile, binary = '(binário)') => `${STATUS_MARK[f.status]} ${f.from ? `${f.from} → ` : ''}${f.path}${f.binary ? ` ${binary}` : ''}`
/** Uma linha por arquivo, para a revisora. */
export function statLines(files: ChangedFile[], max = 200): string {
  const lines = files.slice(0, max).map((f) => statLine(f))
  if (files.length > max) lines.push(`… e mais ${files.length - max}`)
  return lines.join('\n')
}
