// O que o cartão da tarefa mostra, sem React: título pelo estado, fatos separados pela origem e ações possíveis.
// Fica fora do .tsx para os testes (type stripping do Node não aceita JSX) conferirem os textos e as regras.
import { t } from '../../shared/i18n'
import { canAskOpinion, canConfirm, canExtend, checkable, correctionsFor, roundsAllowed, vetoes, type CheckRecord, type TaskReason, type TeamTask } from '../../shared/acceptance'
import { statLine, type CandidateSummary } from '../../shared/candidate'
import type { ReviewAccess } from '../../shared/review-access'
import { checkReasonText, checkTitle, reviewAccessText } from './engine'

export type Tone = 'ok' | 'info' | 'warn' | 'bad'
/** Quem afirma cada fato: o app (git e teste), a revisora, a implementadora (relato, não prova) ou você. */
export type Origin = 'app' | 'reviewer' | 'writer' | 'you'
export interface Fact { label: string; value: string; origin: Origin; by?: string; tone?: Tone; detail?: string }
export interface TaskView {
  title: string
  tone: Tone
  /** Uma linha que explica o título (motivo da pendência, o que falta). */
  lead?: string
  facts: Fact[]
  canConfirm: boolean
  /** Pode rodar o teste agora (há comando confirmado no projeto) ou precisa configurar antes. */
  check: 'run' | 'configure' | null
  /** Segunda opinião disponível agora (E5 · T22): revisão entregue, sem parecer desta versão e coordenadora só leitura. */
  opinion: boolean
  /** Achados que a pessoa pode mandar de volta à implementadora (ação sobre achado, E5 · T21); vazio = sem a ação. */
  findings: string[]
  /** O que dá para fazer agora, numa frase (E5 · T21). */
  next?: string
  /** Rodada atual e permitidas (as do perfil mais as pedidas pela pessoa). */
  round: { n: number; max: number }
}

const REVIEW_PROBLEM: Record<string, string> = {
  missing: 'a revisora não entregou o bloco de parecer',
  unterminated: 'o bloco de parecer ficou sem fechamento',
  duplicate: 'a revisora entregou mais de um bloco de parecer',
  malformed: 'o parecer não é um JSON válido',
  wrong_types: 'o parecer tem campos com tipo errado',
  mixed_protocol: 'o parecer mistura o formato antigo e o novo',
  unknown_version: 'o parecer usa uma versão desconhecida',
  unknown_decision: 'o parecer traz uma decisão desconhecida',
  unknown_criterion: 'o parecer cita um critério que não existe nesta tarefa',
  foreign_evidence: 'o parecer cita uma evidência que não é desta rodada',
  no_findings: 'a revisora pediu correção sem dizer o quê',
  no_reason: 'a revisora bloqueou sem dizer por quê'
}

/** Motivo de uma pendência, para o usuário. */
export function taskReasonText(reason?: TaskReason, note?: string): string {
  if (!reason) return ''
  if (reason === 'check_candidate_changed') return t('o teste não vale para a versão entregue: a pasta mudou antes ou durante o teste')
  if (reason.startsWith('check_')) return t('o teste não rodou: {why}', { why: checkReasonText(reason.slice(6) as CheckRecord['reason']) })
  if (reason === 'review_blocked') return note ? t('a revisora bloqueou: {why}', { why: note }) : t('a revisora bloqueou a tarefa')
  if (reason === 'review_revise') return t('a segunda opinião pediu correção; veja os achados')
  if (reason.startsWith('review_')) return t(REVIEW_PROBLEM[reason.slice(7)] ?? 'o parecer não pôde ser lido')
  switch (reason) {
    case 'round_limit': return t('as rodadas acabaram com correções pendentes')
    case 'no_new_information': return t('a revisão repetiu o mesmo pedido, sem informação nova')
    case 'agent_failed': return note ? t('um agente falhou: {why}', { why: note }) : t('um agente falhou')
    case 'test_files_changed': return t('a tarefa mudou arquivos de teste; confira antes de aceitar')
    case 'diff_incomplete': return t('a lista de alterações veio incompleta; confira a pasta antes de aceitar')
    case 'attribution_overlap': return t('a tarefa mexeu em arquivos que já tinham mudanças antes dela; confira o que é de cada uma')
    case 'concurrent_change': return t('o git mudou de branch ou de commit durante a tarefa; parte das alterações pode não ser dela')
    case 'candidate_changed': return t('a pasta mudou depois da entrega; o parecer e o teste são de uma versão anterior')
    case 'reviewer_unrestricted': return t('não há revisão automática nesta combinação; confira você a entrega')
    case 'changed_during_review': return t('a pasta mudou enquanto a revisora conferia; o parecer não vale para a versão atual')
    case 'budget_calls': return t('o limite de chamadas desta tarefa foi atingido; nenhuma chamada nova foi feita')
    case 'budget_time': return t('o tempo total da tarefa acabou; a execução foi interrompida')
    case 'remote_unknown': return note ? t('a conexão caiu e o resultado no servidor é desconhecido: {why}', { why: note }) : t('a conexão caiu e o resultado no servidor é desconhecido')
    case 'controller_lost': return t('a tela recarregou no meio da tarefa; nada foi reenviado e esta é a última revisão conhecida')
  }
  return ''
}

/** Título e tom do cartão pelo estado da tarefa. "Verificado" só existe se o estado vier assim do contrato. */
export function taskHeadline(x: TeamTask): { title: string; tone: Tone; lead?: string } {
  if (x.confirmation && x.stale) {
    return { title: t('Confirmado por você · a pasta mudou depois'), tone: 'warn',
      lead: t('O que você confirmou não é mais o que está na pasta. A confirmação fica só como histórico.') }
  }
  if (x.confirmation) {
    return { title: t('Confirmado por você'), tone: 'ok',
      lead: x.confirmation.from === 'test_passed' ? t('Você conferiu depois de o teste passar nesta rodada.')
        : x.confirmation.from === 'delivered' ? t('Você conferiu a alteração sem teste automático. O teste não foi marcado como passado.')
          : t('Você decidiu aceitar com a pendência: {why}.', { why: taskReasonText(x.reason, x.note) }) }
  }
  switch (x.state) {
    case 'running': return { title: t('Em andamento'), tone: 'info' }
    case 'verified': return { title: t('Verificado'), tone: 'ok' }
    case 'test_passed': return { title: t('Teste passou nesta rodada'), tone: 'info', lead: t('Falta a sua conferência para aceitar a alteração.') }
    case 'delivered': return { title: t('Alteração entregue · aguardando conferência'), tone: 'info',
      lead: t('Não há teste configurado. Configure e rode o teste ou confira a alteração e confirme.') }
    case 'answered': return { title: t('Respondido · sem alteração de código'), tone: 'info' }
    case 'vetoed': {
      const s = x.check?.status
      return { title: s === 'timed_out' ? t('Teste excedeu o tempo · aceite bloqueado') : s === 'cancelled' ? t('Teste interrompido · aceite bloqueado') : t('Teste falhou · aceite bloqueado'),
        tone: 'bad', lead: x.reason === 'round_limit' ? t('As rodadas acabaram sem o teste passar.') : x.reason === 'no_new_information' ? t('A correção não trouxe informação nova.') : undefined }
    }
    case 'pending': return { title: t('Pendente'), tone: 'warn', lead: taskReasonText(x.reason, x.note) }
    case 'cancelled': return { title: t('Cancelada'), tone: 'info', lead: t('Nada foi aceito. O que a implementadora já alterou continua na pasta.') }
    case 'interrupted': return { title: t('Interrompida'), tone: 'warn', lead: t('O app fechou durante a execução. Confira a pasta antes de rodar de novo.') }
    case 'superseded': return { title: t('Substituída por uma tarefa mais nova'), tone: 'info' }
    case 'confirmed': return { title: t('Confirmado por você'), tone: 'ok' }
  }
  return { title: x.state, tone: 'info' }
}

const toneOfCheck = (c: CheckRecord): Tone => (c.status === 'passed' ? 'ok' : vetoes(c) ? 'bad' : 'warn')

/** Resultado preso a outro candidato (E2): o parecer ou o teste foram feitos numa versão anterior da pasta. */
const otherVersion = (x: TeamTask, digest?: string) => !!digest && !!x.candidate?.ok && digest !== x.candidate.digest

/** Alteração pelo candidato: arquivos da tarefa (lista com status), commits, preexistência e o que impede a atribuição. */
function candidateFact(x: TeamTask, c: CandidateSummary): Fact {
  const n = c.fileCount ?? c.files.length
  if (!c.ok) return { label: t('Alteração'), origin: 'app', tone: 'warn', value: t('não deu para ler a pasta'), detail: c.detail || undefined }
  const overlap = c.files.filter((f) => f.overlap).map((f) => f.path)
  const notes = [
    !c.complete && t('lista incompleta: {why}', { why: c.detail ?? '' }),
    c.attribution === 'concurrent' && t('o git mudou de branch ou de commit durante a tarefa'),
    overlap.length && t('já tinham mudanças antes da tarefa: {files}', { files: overlap.slice(0, 10).join(', ') + (overlap.length > 10 ? '…' : '') }),
    c.commits && t('inclui {n} commit(s) feitos durante a tarefa', { n: c.commits }),
    c.preexisting && t('{n} arquivo(s) já alterados antes da tarefa ficaram de fora', { n: c.preexisting }),
    c.digest && t('conteúdo conferido: {id}', { id: c.digest.slice(0, 12) })
  ].filter(Boolean) as string[]
  const list = c.files.map((f) => statLine(f, t('(binário)'))).join('\n') + (n > c.files.length ? `\n${t('… e mais {n}', { n: n - c.files.length })}` : '')
  const value = x.change === 'no' ? t('nenhuma alteração de código')
    : n ? t('{n} arquivo(s) alterado(s) pela tarefa', { n }) : t('nenhum arquivo alterado, mas não dá para concluir')
  return { label: t('Alteração'), origin: 'app', value, tone: c.attribution === 'ok' && c.complete ? undefined : 'warn',
    detail: [n ? list : '', ...notes].filter(Boolean).join('\n') || undefined }
}

/** Fatos da revisão atual, cada um com a sua origem. O relato da implementadora nunca conta como teste. */
export function taskFacts(x: TeamTask): Fact[] {
  const out: Fact[] = []
  // Papéis congelados no início: quem implementa e quem confere (a revisora, você, ou você com segunda opinião).
  out.push({ label: t('Papéis'), origin: 'app',
    value: x.mode === 'solo' ? t('{w} implementa · você confere', { w: x.writer })
      : x.noReviewer ? t('{w} implementa · você confere (sem revisão automática)', { w: x.writer })
        : t('{w} implementa · {r} revisa', { w: x.writer, r: x.reviewer }) })
  out.push({ label: t('Pasta'), value: x.cwd, origin: 'app' })
  // Base (E2): de onde a tarefa partiu, e o que já estava diferente antes dela (fica fora da conta da tarefa).
  if (x.base?.ok) {
    const b = x.base
    out.push({ label: t('Base'), origin: 'app',
      value: `${b.branch ?? t('sem branch')} @ ${b.head ? b.head.slice(0, 7) : t('sem commits')}`,
      detail: [b.dirty.length && t('{n} arquivo(s) já alterados antes da tarefa', { n: b.dirty.length }), !b.complete && t('a foto da pasta ficou incompleta')].filter(Boolean).join('\n') || undefined })
  }
  // Só o que foi observado nesta revisão: tarefa interrompida antes da entrega não ganha alteração nem teste.
  if (x.change && x.candidate) out.push(candidateFact(x, x.candidate))
  else if (x.change) {
    out.push({ label: t('Alteração'), origin: 'app', value: x.change === 'no' ? t('nenhuma alteração de código') : x.change === 'unknown' ? t('não deu para observar a pasta') : x.diffStat?.trim() ? x.diffStat.trim().split('\n').pop()!.trim() : t('arquivos alterados'),
      detail: x.diffStat?.trim() || undefined })
  }
  if (x.check) {
    const old = otherVersion(x, x.check.candidate)
    out.push({ label: t('Teste'), origin: 'app', value: old ? `${checkTitle(x.check)} ${t('(versão anterior)')}` : checkTitle(x.check),
      tone: old && x.check.status === 'passed' ? 'warn' : toneOfCheck(x.check), detail: [x.check.detail, x.check.output].filter(Boolean).join('\n') || undefined })
  }
  else if (x.delivered && x.change !== 'no') {
    out.push({ label: t('Teste'), origin: 'app', tone: 'warn', value: x.config.command ? t('sem resultado do teste nesta rodada') : t('Teste não configurado') })
  }
  if (x.review) {
    const r = x.review
    const value = r.status !== 'valid' ? t('parecer inválido: {why}', { why: t(REVIEW_PROBLEM[r.problem ?? ''] ?? 'o parecer não pôde ser lido') })
      : r.decision === 'accept' ? t('aceitou') : r.decision === 'revise' ? t('pediu correção') : t('bloqueou')
    const old = otherVersion(x, r.candidate)
    out.push({ label: r.requested ? t('Segunda opinião') : t('Revisão'), origin: 'reviewer', by: r.by, value: old ? `${value} ${t('(versão anterior)')}` : value,
      tone: r.status !== 'valid' || old ? 'warn' : r.decision === 'accept' ? undefined : 'warn',
      detail: [...r.findings.map((f) => `• ${f}`), r.reason].filter(Boolean).join('\n') || undefined })
  }
  else if (x.noReviewer) {
    out.push({ label: t('Revisão'), origin: 'app', tone: 'warn', value: t('sem revisora automática: {why}', { why: reviewAccessText(x.noReviewer) }) })
  }
  if (x.writerReport?.changes.length || x.writerReport?.tests.length) {
    out.push({ label: t('Relato da implementadora'), origin: 'writer', by: x.writer, value: t('não é prova; confira na alteração'),
      detail: [...x.writerReport.changes.map((c) => `• ${c}`), ...x.writerReport.tests.map((c) => `• ${t('teste citado: {name}', { name: c })}`)].join('\n') })
  }
  if (x.confirmation) {
    out.push({ label: t('Conferência'), origin: 'you', tone: x.stale ? 'warn' : 'ok',
      value: x.stale ? t('confirmada na rodada {n} · a pasta mudou depois', { n: x.confirmation.revision }) : t('confirmada na rodada {n}', { n: x.confirmation.revision }) })
  }
  return out
}

/**
 * Cartão completo. `hasCheck`: o projeto tem comando de teste confirmado (dá para rodar agora);
 * `canAutoCheck`: este computador roda o teste sozinho (Windows local); `reviewer`: acesso da coordenadora pela matriz
 * (a segunda opinião só existe com modo só leitura conferido).
 */
export function taskView(x: TeamTask, o: { hasCheck: boolean; canAutoCheck: boolean; reviewer?: ReviewAccess }): TaskView {
  const head = taskHeadline(x)
  // Sem resultado nesta versão: nunca rodou, não concluiu, ou rodou numa versão anterior da pasta (E2: verificação independente).
  const missing = !x.check || x.check.status === 'not_configured' || x.check.status === 'not_run' || x.check.status === 'unknown' || otherVersion(x, x.check.candidate)
  const check = !checkable(x) || !missing || !o.canAutoCheck ? null : o.hasCheck ? 'run' : 'configure'
  const confirm = canConfirm(x)
  const opinion = !!o.reviewer?.ok && canAskOpinion(x)
  const findings = canExtend(x) ? correctionsFor(x) : []
  return { ...head, facts: taskFacts(x), canConfirm: confirm, check, opinion, findings, round: { n: x.revision, max: roundsAllowed(x) },
    next: nextStep(x, { confirm, check, opinion, fix: findings.length > 0 }) }
}

/** O próximo passo numa frase, com as ações que o cartão oferece agora (na ordem dos botões). */
export function nextStep(x: TeamTask, a: { confirm: boolean; check: 'run' | 'configure' | null; opinion: boolean; fix: boolean }): string | undefined {
  if (x.state === 'running' || x.state === 'superseded' || x.state === 'answered' || (x.confirmation && !x.stale)) return undefined
  const steps = [
    a.fix && t('pedir a correção dos achados'),
    a.check === 'run' && t('rodar o teste'),
    a.check === 'configure' && t('configurar o teste'),
    a.opinion && t('pedir uma segunda opinião'),
    a.confirm && t('conferir a alteração e confirmar')
  ].filter(Boolean) as string[]
  if (!steps.length) {
    if (x.state === 'cancelled') return undefined
    // Sem ação no cartão: o caminho é conferir a pasta e pedir de novo (nada é reenviado sozinho).
    return t('Próximo passo: conferir a pasta e enviar o objetivo de novo, se ainda fizer sentido.')
  }
  const list = steps.length === 1 ? steps[0] : `${steps.slice(0, -1).join(', ')} ${t('ou')} ${steps.at(-1)}`
  return t('Próximo passo: {steps}.', { steps: list })
}

export const ORIGIN_LABEL: Record<Origin, string> = { app: 'Volitt', reviewer: 'revisora', writer: 'implementadora', you: 'você' }
